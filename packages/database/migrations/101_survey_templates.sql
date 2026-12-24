-- SPDX-License-Identifier: Apache-2.0
-- 101 - supplier surveys, part 1: templates and their questions
--
-- A survey is a structured set of questions an organisation puts to a supplier about facts the organisation does not hold
-- itself. This migration holds the template side: a template (a code and a version, in draft, published or retired) and its
-- questions. Migration 102 holds the requests, the rounds and the answers; migration 103 the grants, the audit actions and
-- the transition function.
--
-- What a survey is NOT, stated here because the database is where it can be enforced:
--   * It is not an input of an assessment. No rule reads these tables, so none of them carries the change-tracking trigger of
--     migration 085, and an answer never changes a result, a gap or the condition for freezing a review. A supplier's statement
--     is data to be examined, not evidence. The only bridge is a file: a question of kind `evidence` names a file uploaded
--     through the ordinary evidence route, which is scanned and reviewed as any other.
--   * It is not a language of expressions. Validation is a fixed set of constraints per question kind (below), and no question
--     depends on another.
--   * It holds nothing specific to one customer, one industry or one ERP system. The product installs no template.
--
-- A template is mutable only while it is a draft. A published template and its questions never change (a correction is a new
-- version), which is what lets an answer be read years later against the questions that were actually asked.
--
-- The surveys are visible to a supplier account only through its own requests. That restriction is enforced here, by a
-- restrictive row-level policy that reads the CURRENT assignment of the signed-in identity (`identities.supplier_id`), and not
-- only by the route: a request, its answers and its template are invisible to an identity assigned to another supplier, also
-- after the identity has been moved from one supplier to another. The helpers are in this migration, the policies in 102
-- (they need the request table).
--
-- Rules for a new tenant table are followed here: tenant_id is part of every key, row-level security is enabled and forced,
-- the policy is `tenant_isolation`, and `openppwr_app` is the only runtime role with a grant (103).

BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------------------------

-- Text in up to three languages: {"en": "...", "pl": "...", "de": "..."}; every present value is a string of 1 to p_max
-- characters after trimming; with p_require_one at least one language is present.
CREATE FUNCTION openppwr_survey_text_ok(p_value jsonb, p_max integer, p_require_one boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN coalesce(jsonb_typeof(p_value), '') <> 'object' THEN false
    ELSE NOT EXISTS (
           SELECT 1 FROM jsonb_each(p_value) AS e
            WHERE e.key NOT IN ('en', 'pl', 'de')
               OR jsonb_typeof(e.value) <> 'string'
               OR char_length(btrim(e.value #>> '{}')) NOT BETWEEN 1 AND p_max)
         AND (NOT p_require_one OR p_value <> '{}'::jsonb)
  END
$$;

-- The shape of a question, by kind. Options only for the two choice kinds (2 to 50, each a code and a label); `constraints`
-- only with the keys min, max, maxLength, unitLabel and only where they make sense for the kind; `evidence_type` only for
-- the kind `evidence`.
CREATE FUNCTION openppwr_survey_question_shape_ok(p_kind text, p_options jsonb, p_constraints jsonb, p_evidence_type text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_option jsonb;
  v_codes text[] := '{}';
  v_code text;
  v_key text;
BEGIN
  IF coalesce(jsonb_typeof(p_options), '') <> 'array' OR coalesce(jsonb_typeof(p_constraints), '') <> 'object' THEN RETURN false; END IF;
  IF (p_kind = 'evidence') <> (p_evidence_type IS NOT NULL) THEN RETURN false; END IF;
  IF p_evidence_type IS NOT NULL AND p_evidence_type !~ '^[A-Za-z0-9_.-]{1,80}$' THEN RETURN false; END IF;

  IF p_kind IN ('single_choice', 'multi_choice') THEN
    IF jsonb_array_length(p_options) NOT BETWEEN 2 AND 50 THEN RETURN false; END IF;
    FOR v_option IN SELECT e.value FROM jsonb_array_elements(p_options) AS e LOOP
      IF jsonb_typeof(v_option) <> 'object' THEN RETURN false; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_option) AS k WHERE k NOT IN ('code', 'label')) THEN RETURN false; END IF;
      IF NOT (v_option ? 'code') OR NOT (v_option ? 'label') THEN RETURN false; END IF;
      IF jsonb_typeof(v_option -> 'code') <> 'string' THEN RETURN false; END IF;
      v_code := v_option ->> 'code';
      IF v_code !~ '^[a-z0-9][a-z0-9_-]{0,63}$' OR v_code = ANY (v_codes) THEN RETURN false; END IF;
      IF NOT openppwr_survey_text_ok(v_option -> 'label', 200, true) THEN RETURN false; END IF;
      v_codes := v_codes || v_code;
    END LOOP;
  ELSIF jsonb_array_length(p_options) <> 0 THEN
    RETURN false;
  END IF;

  FOR v_key IN SELECT k FROM jsonb_object_keys(p_constraints) AS k LOOP
    IF v_key NOT IN ('min', 'max', 'maxLength', 'unitLabel') THEN RETURN false; END IF;
  END LOOP;

  IF p_constraints ? 'min' OR p_constraints ? 'max' THEN
    IF p_kind NOT IN ('number', 'multi_choice') THEN RETURN false; END IF;
    IF p_constraints ? 'min' AND jsonb_typeof(p_constraints -> 'min') <> 'number' THEN RETURN false; END IF;
    IF p_constraints ? 'max' AND jsonb_typeof(p_constraints -> 'max') <> 'number' THEN RETURN false; END IF;
    IF p_constraints ? 'min' AND p_constraints ? 'max' AND (p_constraints ->> 'min')::numeric > (p_constraints ->> 'max')::numeric THEN RETURN false; END IF;
    IF p_kind = 'multi_choice' THEN
      -- a number of selected options: whole and not negative
      IF p_constraints ? 'min' AND ((p_constraints ->> 'min')::numeric <> trunc((p_constraints ->> 'min')::numeric) OR (p_constraints ->> 'min')::numeric < 0) THEN RETURN false; END IF;
      IF p_constraints ? 'max' AND ((p_constraints ->> 'max')::numeric <> trunc((p_constraints ->> 'max')::numeric) OR (p_constraints ->> 'max')::numeric < 1) THEN RETURN false; END IF;
    END IF;
  END IF;
  IF p_constraints ? 'maxLength' THEN
    IF p_kind <> 'text' OR jsonb_typeof(p_constraints -> 'maxLength') <> 'number' THEN RETURN false; END IF;
    IF (p_constraints ->> 'maxLength')::numeric <> trunc((p_constraints ->> 'maxLength')::numeric) OR (p_constraints ->> 'maxLength')::numeric NOT BETWEEN 1 AND 2000 THEN RETURN false; END IF;
  END IF;
  IF p_constraints ? 'unitLabel' THEN
    IF p_kind <> 'number' OR jsonb_typeof(p_constraints -> 'unitLabel') <> 'string' OR char_length(btrim(p_constraints ->> 'unitLabel')) NOT BETWEEN 1 AND 30 THEN RETURN false; END IF;
  END IF;
  RETURN true;
END;
$$;

-- Who is acting, as the row-level policies of the survey tables need to know it. The server sets `openppwr.actor_id` for the
-- transaction (`withTenantTransaction`); the answer is read from `identities` each time, so a change of the assignment of an
-- account takes effect at once, in the next statement.
--   none      no actor is set (a migration, a maintenance connection): the tenant policy alone applies
--   supplier  the identity holds the role `supplier_user`
--   staff     any other role
--   unknown   an actor is set that is not an identity of the tenant: nothing is visible
CREATE FUNCTION openppwr_survey_actor_kind(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN nullif(current_setting('openppwr.actor_id', true), '') IS NULL THEN 'none'
    ELSE coalesce(
      (SELECT CASE WHEN i.role = 'supplier_user' THEN 'supplier' ELSE 'staff' END
         FROM identities i
        WHERE i.tenant_id = p_tenant AND i.id = nullif(current_setting('openppwr.actor_id', true), '')::uuid),
      'unknown')
  END
$$;

-- The supplier a supplier account is assigned to now; NULL for a blocked account, an account of another role and no actor.
CREATE FUNCTION openppwr_survey_actor_supplier(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT i.supplier_id
    FROM identities i
   WHERE i.tenant_id = p_tenant AND i.id = nullif(current_setting('openppwr.actor_id', true), '')::uuid
     AND i.role = 'supplier_user' AND i.active
$$;

REVOKE ALL ON FUNCTION openppwr_survey_text_ok(jsonb, integer, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION openppwr_survey_question_shape_ok(text, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION openppwr_survey_actor_kind(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION openppwr_survey_actor_supplier(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_survey_text_ok(jsonb, integer, boolean) TO openppwr_app;
GRANT EXECUTE ON FUNCTION openppwr_survey_question_shape_ok(text, jsonb, jsonb, text) TO openppwr_app;
GRANT EXECUTE ON FUNCTION openppwr_survey_actor_kind(uuid) TO openppwr_app;
GRANT EXECUTE ON FUNCTION openppwr_survey_actor_supplier(uuid) TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Templates
-- ---------------------------------------------------------------------------------------------------------------------

CREATE TABLE survey_templates (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  version integer NOT NULL CHECK (version >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  title jsonb NOT NULL CHECK (openppwr_survey_text_ok(title, 200, true)),
  intro jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (openppwr_survey_text_ok(intro, 2000, false)),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  retired_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT survey_templates_code_version UNIQUE (tenant_id, code, version),
  CONSTRAINT survey_templates_dates_follow_status CHECK (
    (status = 'draft' AND published_at IS NULL AND retired_at IS NULL)
    OR (status = 'published' AND published_at IS NOT NULL AND retired_at IS NULL)
    OR (status = 'retired' AND published_at IS NOT NULL AND retired_at IS NOT NULL))
);

-- One draft per code at a time: a second draft would be two competing next versions.
CREATE UNIQUE INDEX survey_templates_one_draft ON survey_templates (tenant_id, code) WHERE status = 'draft';
CREATE INDEX survey_templates_by_code ON survey_templates (tenant_id, code, version DESC);

COMMENT ON TABLE survey_templates IS 'A supplier survey template: a code and a version, in draft, published or retired. Title and introduction in up to three languages. Mutable only while a draft. Not an input of an assessment.';

CREATE TABLE survey_questions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  template_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{0,62}$'),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('text', 'number', 'yes_no_unknown', 'single_choice', 'multi_choice', 'date', 'evidence')),
  required boolean NOT NULL DEFAULT false,
  label jsonb NOT NULL CHECK (openppwr_survey_text_ok(label, 500, true)),
  help jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (openppwr_survey_text_ok(help, 2000, false)),
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_type text,
  PRIMARY KEY (tenant_id, template_id, code),
  FOREIGN KEY (tenant_id, template_id) REFERENCES survey_templates (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT survey_questions_position UNIQUE (tenant_id, template_id, position),
  CONSTRAINT survey_questions_shape CHECK (openppwr_survey_question_shape_ok(kind, options, constraints, evidence_type))
);

COMMENT ON TABLE survey_questions IS 'A question of a survey template. The kind fixes the form of the answer and the constraints that may be set; `yes_no_unknown` has three values on purpose, because "unknown" is an answer. Immutable once the template is published.';

-- ---------------------------------------------------------------------------------------------------------------------
-- Immutability after publication
-- ---------------------------------------------------------------------------------------------------------------------

CREATE FUNCTION survey_templates_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a survey template is created as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- Not granted to the runtime role at all; this is for a direct connection and lets a cascade through.
    IF OLD.status <> 'draft' AND pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'a published or retired survey template cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.tenant_id, NEW.id, NEW.code, NEW.version, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.code, OLD.version, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'the identity of a survey template (code, version, author, creation time) never changes' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status = 'draft' THEN
      RETURN NEW;
    ELSIF NEW.status = 'published' THEN
      IF NOT EXISTS (SELECT 1 FROM survey_questions q WHERE q.tenant_id = NEW.tenant_id AND q.template_id = NEW.id) THEN
        RAISE EXCEPTION 'a survey template with no question cannot be published' USING ERRCODE = 'check_violation';
      END IF;
      NEW.published_at := coalesce(NEW.published_at, clock_timestamp());
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a draft is published or stays a draft' USING ERRCODE = 'check_violation';
  ELSIF OLD.status = 'published' THEN
    IF NEW.status = 'retired' AND NEW.title = OLD.title AND NEW.intro = OLD.intro AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at THEN
      NEW.retired_at := coalesce(NEW.retired_at, clock_timestamp());
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a published survey template does not change; it is retired, and a correction is a new version' USING ERRCODE = 'check_violation';
  END IF;
  RAISE EXCEPTION 'a retired survey template does not change' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER survey_templates_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_templates
  FOR EACH ROW EXECUTE FUNCTION survey_templates_guard();

CREATE FUNCTION survey_questions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT t.status INTO v_status FROM survey_templates t WHERE t.tenant_id = OLD.tenant_id AND t.id = OLD.template_id;
    -- A template that is gone (a cascade) lets its questions go; a template that is visible and not a draft does not.
    IF FOUND AND v_status <> 'draft' THEN
      RAISE EXCEPTION 'the questions of a published or retired survey template are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  SELECT t.status INTO v_status FROM survey_templates t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.template_id;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'the questions of a published or retired survey template are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.template_id, NEW.code) IS DISTINCT FROM (OLD.tenant_id, OLD.template_id, OLD.code) THEN
    RAISE EXCEPTION 'the template and the code of a question never change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER survey_questions_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_questions
  FOR EACH ROW EXECUTE FUNCTION survey_questions_guard();

REVOKE ALL ON FUNCTION survey_templates_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION survey_questions_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- Row-level security (the supplier restriction is added in 102, with the request table it reads)
-- ---------------------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_templates', 'survey_questions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
  END LOOP;
END
$rls$;

DO $assert$
DECLARE
  v_table text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_templates', 'survey_questions']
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
  -- The shape checks refuse what they must refuse (a negative control of the migration itself).
  IF openppwr_survey_text_ok('{"fr": "x"}'::jsonb, 100, true) OR openppwr_survey_text_ok('{}'::jsonb, 100, true) OR NOT openppwr_survey_text_ok('{"en": "x"}'::jsonb, 100, true) THEN
    RAISE EXCEPTION 'the check of a translated text does not behave as specified';
  END IF;
  IF openppwr_survey_question_shape_ok('text', '[]'::jsonb, '{"min": 1}'::jsonb, NULL)
     OR openppwr_survey_question_shape_ok('evidence', '[]'::jsonb, '{}'::jsonb, NULL)
     OR openppwr_survey_question_shape_ok('single_choice', '[]'::jsonb, '{}'::jsonb, NULL)
     OR NOT openppwr_survey_question_shape_ok('number', '[]'::jsonb, '{"min": 0, "max": 10, "unitLabel": "kg"}'::jsonb, NULL) THEN
    RAISE EXCEPTION 'the check of the shape of a question does not behave as specified';
  END IF;
END
$assert$;

COMMIT;
