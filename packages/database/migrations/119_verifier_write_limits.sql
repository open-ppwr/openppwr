-- SPDX-License-Identifier: Apache-2.0
-- 119: what the credential of the verifier can change no longer decides what is in force (review S20d).
--
-- The database holds the rule itself, whatever the verifier's code does:
--   * a proposal that is rejected and differs from the assessment in force marks the pair as out of date. The mark blocks readiness and the freeze, and only a
--     promoted proposal (or a newer assessment) removes it: a confirmation does not;
--   * the confirmation instant and every change of a gap go through functions and guards of the database only;
--   * a review snapshot is refused while a required rule has a FAIL, an UNKNOWN, a missing or out-of-date pair or an open gap (`openppwr_review_blockers`,
--     the same function readiness reads), and the dossier requires the whole review to equal what the database recorded at the freeze.

BEGIN;

-- ---- the data committed after a run was requested (S20d-03) --------------------------------------------------------------------
ALTER TABLE assessment_runs
  ADD COLUMN request_snapshot pg_snapshot,
  ADD COLUMN confirmed_outcomes jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE assessment_runs ALTER COLUMN request_snapshot SET DEFAULT pg_current_snapshot();
ALTER TABLE assessment_input_changes ADD COLUMN xact_id xid8;
CREATE FUNCTION openppwr_input_change_xact() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.xact_id := pg_current_xact_id();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_input_change_xact() FROM PUBLIC;
CREATE TRIGGER assessment_input_changes_xact BEFORE INSERT OR UPDATE ON assessment_input_changes
  FOR EACH ROW EXECUTE FUNCTION openppwr_input_change_xact();

-- ---- one source of "what blocks a review" --------------------------------------------------------------------------------------
CREATE INDEX assessments_rejected_by_pair ON assessments (tenant_id, subject_kind, subject_key, rule_id) WHERE status = 'rejected';

CREATE FUNCTION openppwr_version_key(p_version text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT array_agg((CASE WHEN s ~ '^[0-9]+$' THEN lpad(s, 30, '0') ELSE s END) COLLATE "C" ORDER BY o) FROM unnest(string_to_array(p_version, '.')) WITH ORDINALITY AS t(s, o)
$$;

-- The rule versions in force on the day of `p_at` (UTC): the selection of `selectApplicableRules` (precedence, later start, higher version).
CREATE FUNCTION openppwr_rules_in_force(p_tenant uuid, p_at timestamptz) RETURNS TABLE (rule_id text, version text, subject_kind text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT DISTINCT ON (r.rule_id) r.rule_id, r.version, coalesce(r.subject_kind, 'packaging')
    FROM rule_versions r
   WHERE r.tenant_id = p_tenant AND r.lifecycle_status IN ('draft', 'approved') AND r.effective_from <= (p_at AT TIME ZONE 'UTC')::date
     AND (r.effective_to IS NULL OR r.effective_to >= (p_at AT TIME ZONE 'UTC')::date)
   ORDER BY r.rule_id, coalesce(r.precedence, 0) DESC, r.effective_from DESC, openppwr_version_key(r.version) DESC
$$;

-- Rejected proposals that still stand against what is in force: the pair has no assessment, or the rejected proposal is newer and says something else.
CREATE FUNCTION openppwr_marked_rejections(p_tenant uuid)
RETURNS TABLE (subject_kind text, subject_key text, subject jsonb, packaging_id text, rule_id text, rule_version text, run_id uuid, recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT p.subject_kind, p.subject_key, p.subject, p.packaging_id, p.rule_id, p.rule_version, p.run_id, p.recorded_at
    FROM assessments p
    JOIN assessment_results pr ON pr.tenant_id = p.tenant_id AND pr.assessment_id = p.id
    LEFT JOIN LATERAL (
      SELECT a.id, a.rule_version, a.input_snapshot, a.evidence_snapshot, a.recorded_at, a.confirmed_at FROM assessments a
       WHERE a.tenant_id = p.tenant_id AND a.subject_kind = p.subject_kind AND a.subject_key = p.subject_key AND a.rule_id = p.rule_id AND a.status = 'completed'
       ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1) cur ON true
    LEFT JOIN assessment_results cr ON cr.tenant_id = p.tenant_id AND cr.assessment_id = cur.id
   WHERE p.tenant_id = p_tenant AND p.status = 'rejected'
     AND (cur.id IS NULL OR (p.recorded_at > GREATEST(cur.recorded_at, cur.confirmed_at)
          AND ROW(p.rule_version, p.input_snapshot, p.evidence_snapshot, pr.outcome, pr.explanation, pr.missing_inputs, pr.missing_evidence, pr.evidence_ids)
              IS DISTINCT FROM ROW(cur.rule_version, cur.input_snapshot, cur.evidence_snapshot, cr.outcome, cr.explanation, cr.missing_inputs, cr.missing_evidence, cr.evidence_ids)))
$$;

-- What a run attested, written by the database when the run ends (no service holds a right to these columns; chunks are purged, these stay):
--   planned_subjects   the subjects of the computed kinds the run planned (`kind␟key`)
--   packaging_answers  the pairs `packaging␟rule` of rules of another kind for which the assessor wrote, or found unchanged, a result about the packaging itself
-- `unchanged_ids` is what the assessor of an incremental run computed and found identical to the assessment in force: the only pairs that can be confirmed.
ALTER TABLE assessment_runs ADD COLUMN planned_subjects text[], ADD COLUMN packaging_answers text[];
ALTER TABLE assessment_run_chunks ADD COLUMN unchanged_ids uuid[] NOT NULL DEFAULT '{}';
GRANT UPDATE (unchanged_ids) ON assessment_run_chunks TO openppwr_assessor;

-- The latest run over the whole tenant (no restriction) that has computed the set of subjects as it is now: requested after every recorded change of the data, committed
-- before the request, and after every rule of a computed kind in force at `p_at` was loaded and had taken effect.
CREATE FUNCTION openppwr_covering_run(p_tenant uuid, p_at timestamptz) RETURNS TABLE (requested_at timestamptz, planned_subjects text[], packaging_answers text[])
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT r.requested_at, r.planned_subjects, r.packaging_answers FROM assessment_runs r
   WHERE r.tenant_id = p_tenant AND r.scope = '{}'::jsonb AND r.status IN ('succeeded', 'incomplete') AND r.planned_subjects IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM assessment_input_changes x WHERE x.tenant_id = p_tenant
                      AND (x.changed_at > r.requested_at OR (x.xact_id IS NOT NULL AND x.xact_id < pg_snapshot_xmax(pg_current_snapshot()) AND NOT pg_visible_in_snapshot(x.xact_id, r.request_snapshot))))
     AND NOT EXISTS (SELECT 1 FROM openppwr_rules_in_force(p_tenant, p_at) f JOIN rule_versions v ON v.tenant_id = p_tenant AND v.rule_id = f.rule_id AND v.version = f.version
                      WHERE f.subject_kind IN ('operator', 'operator_market', 'operator_market_year', 'plant_year')
                        AND (v.created_at > r.requested_at OR v.effective_from > (r.basis_at AT TIME ZONE 'UTC')::date))
   ORDER BY r.requested_at DESC LIMIT 1
$$;

-- What blocks a frozen review at `p_at`. Readiness (the application) and the insert of a review snapshot (the database) read this one function.
--   outcome  a current FAIL or UNKNOWN of a required rule version        gap      an open gap of a required rule
--   stale    a result older than the data, or a pair with a standing rejection
--   missing  a packaging (or a market of it) without a current result of a required rule (the kinds the database can enumerate)
--   run      a rule about a producer or a plant is in force and no run over the whole tenant has computed the subjects as they are now
-- A subject that has ended decides nothing: a market the packaging is no longer on, or a subject (a producer, a plant and year, the packaging itself under a rule
-- of another kind) that the covering run, requested after the result, did not compute.
CREATE FUNCTION openppwr_review_blockers(p_tenant uuid, p_at timestamptz)
RETURNS TABLE (kind text, id text, packaging_id text, subject_kind text, subject jsonb, subject_key text, rule_id text, rule_version text, detail text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH in_force AS MATERIALIZED (SELECT * FROM openppwr_rules_in_force(p_tenant, p_at)),
  required AS MATERIALIZED (
    SELECT f.rule_id, f.version, f.subject_kind FROM in_force f
    UNION ALL
    SELECT DISTINCT a.rule_id, a.rule_version, coalesce(v.subject_kind, 'packaging') FROM assessments a
      JOIN rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.rule_id AND v.version = a.rule_version
     WHERE a.tenant_id = p_tenant AND a.status = 'completed' AND NOT EXISTS (SELECT 1 FROM in_force)),
  markets AS MATERIALIZED (
    SELECT p.id AS packaging_id, p.country::text AS country FROM packaging p WHERE p.tenant_id = p_tenant AND p.country ~ '^[A-Z]{2}$'
    UNION
    SELECT m.packaging_id, m.country_code::text FROM packaging_markets_current m WHERE m.tenant_id = p_tenant AND m.withdrawn_on IS NULL AND m.origin <> 'backfilled_from_legacy_country_2_0_0'),
  covering AS MATERIALIZED (SELECT * FROM openppwr_covering_run(p_tenant, p_at)),
  planned AS MATERIALIZED (SELECT unnest(c.planned_subjects) AS key FROM covering c),
  answers AS MATERIALIZED (SELECT unnest(c.packaging_answers) AS key FROM covering c),
  cur AS MATERIALIZED (
    SELECT a.id, a.packaging_id, a.subject_kind, a.subject, a.subject_key, a.rule_id, a.rule_version, a.recorded_at, a.confirmed_at FROM assessments a
     WHERE a.tenant_id = p_tenant AND a.status = 'completed'),
  marked AS MATERIALIZED (SELECT * FROM openppwr_marked_rejections(p_tenant)),
  pairs AS (
    SELECT c.packaging_id, c.subject_kind, c.subject, c.subject_key, c.rule_id, c.rule_version, c.recorded_at FROM cur c
    UNION ALL
    SELECT m.packaging_id, m.subject_kind, m.subject, m.subject_key, m.rule_id, m.rule_version, m.recorded_at FROM marked m),
  -- the pairs whose subject has ended (a packaging under a packaging rule never does)
  ended AS MATERIALIZED (
    SELECT DISTINCT i.subject_kind, i.subject_key, i.rule_id, i.recorded_at FROM pairs i
      JOIN rule_versions v ON v.tenant_id = p_tenant AND v.rule_id = i.rule_id AND v.version = i.rule_version
     WHERE CASE
       WHEN i.subject_kind = 'packaging_market' THEN NOT EXISTS (SELECT 1 FROM markets k WHERE k.packaging_id = i.packaging_id AND k.country = i.subject ->> 'country')
       WHEN coalesce(v.subject_kind, 'packaging') = 'packaging' THEN false
       WHEN i.subject_kind = 'packaging' THEN EXISTS (SELECT 1 FROM covering f WHERE f.requested_at > i.recorded_at)
            AND NOT EXISTS (SELECT 1 FROM answers k WHERE k.key = i.packaging_id || chr(31) || i.rule_id)
       ELSE EXISTS (SELECT 1 FROM covering f WHERE f.requested_at > i.recorded_at)
            AND NOT EXISTS (SELECT 1 FROM planned k WHERE k.key = i.subject_kind || chr(31) || i.subject_key)
     END),
  live AS MATERIALIZED (
    SELECT c.* FROM cur c WHERE NOT EXISTS (SELECT 1 FROM ended e WHERE e.subject_kind = c.subject_kind AND e.subject_key = c.subject_key AND e.rule_id = c.rule_id AND e.recorded_at = c.recorded_at)),
  stale AS (
    SELECT c.packaging_id, c.subject_kind, c.subject, c.subject_key, c.rule_id, c.rule_version FROM live c
     WHERE EXISTS (SELECT 1 FROM assessment_input_changes x WHERE x.tenant_id = p_tenant AND x.packaging_id IN (c.packaging_id, '') AND x.changed_at > GREATEST(c.recorded_at, c.confirmed_at))
        OR EXISTS (SELECT 1 FROM evidence_files f WHERE f.tenant_id = p_tenant AND f.expires_at > GREATEST(c.recorded_at, c.confirmed_at) AND f.expires_at <= p_at
                     AND f.supplier_id IN (SELECT q.supplier_id FROM evidence_requirements q WHERE q.tenant_id = p_tenant AND q.packaging_id = c.packaging_id))
        OR (c.subject_kind IN ('operator', 'operator_market', 'operator_market_year', 'plant_year')
            AND EXISTS (SELECT 1 FROM assessment_input_changes x WHERE x.tenant_id = p_tenant AND x.changed_at > GREATEST(c.recorded_at, c.confirmed_at)))
    UNION
    SELECT m.packaging_id, m.subject_kind, m.subject, m.subject_key, m.rule_id, m.rule_version FROM marked m
     WHERE NOT EXISTS (SELECT 1 FROM ended e WHERE e.subject_kind = m.subject_kind AND e.subject_key = m.subject_key AND e.rule_id = m.rule_id AND e.recorded_at = m.recorded_at))
  SELECT 'outcome', c.id::text, c.packaging_id, c.subject_kind, c.subject, c.subject_key, c.rule_id, c.rule_version, r.outcome
    FROM live c
    JOIN assessment_results r ON r.tenant_id = p_tenant AND r.assessment_id = c.id
    JOIN required q ON q.rule_id = c.rule_id AND q.version = c.rule_version
   WHERE r.outcome IN ('FAIL', 'UNKNOWN')
     -- a result about the packaging under a rule of another kind blocks only while it says that a link is missing
     AND (q.subject_kind = 'packaging' OR c.subject_kind <> 'packaging' OR r.explanation @> '[{"code":"subject_unassigned"}]'::jsonb)
  UNION ALL
  SELECT 'gap', g.id, g.packaging_id, g.subject_kind, g.subject, g.subject_key, g.rule_id, g.rule_version, g.status
    FROM gaps g WHERE g.tenant_id = p_tenant AND g.status NOT IN ('closed', 'superseded') AND g.rule_id IN (SELECT q.rule_id FROM required q)
  UNION ALL
  SELECT 'stale', NULL, s.packaging_id, s.subject_kind, s.subject, s.subject_key, s.rule_id, s.rule_version, NULL
    FROM stale s WHERE EXISTS (SELECT 1 FROM required q WHERE q.rule_id = s.rule_id AND q.version = s.rule_version)
  UNION ALL
  SELECT 'missing', NULL, p.id, q.subject_kind, NULL, NULL, q.rule_id, q.version, NULL
    FROM in_force q JOIN packaging p ON p.tenant_id = p_tenant
   WHERE q.subject_kind = 'packaging' AND NOT EXISTS (SELECT 1 FROM cur c WHERE c.subject_kind = 'packaging' AND c.packaging_id = p.id AND c.rule_id = q.rule_id AND c.rule_version = q.version)
  UNION ALL
  SELECT 'missing', NULL, k.packaging_id, q.subject_kind, NULL, NULL, q.rule_id, q.version, k.country
    FROM in_force q CROSS JOIN markets k
   WHERE q.subject_kind = 'packaging_market'
     AND NOT EXISTS (SELECT 1 FROM cur c WHERE c.subject_kind = 'packaging_market' AND c.packaging_id = k.packaging_id AND c.subject ->> 'country' = k.country AND c.rule_id = q.rule_id AND c.rule_version = q.version)
  UNION ALL
  SELECT 'run', NULL, NULL, q.subject_kind, NULL, NULL, q.rule_id, q.version, NULL
    FROM in_force q WHERE q.subject_kind IN ('operator', 'operator_market', 'operator_market_year', 'plant_year') AND NOT EXISTS (SELECT 1 FROM covering)
$$;

REVOKE ALL ON FUNCTION openppwr_version_key(text), openppwr_rules_in_force(uuid, timestamptz), openppwr_marked_rejections(uuid), openppwr_review_blockers(uuid, timestamptz), openppwr_covering_run(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_version_key(text), openppwr_rules_in_force(uuid, timestamptz), openppwr_marked_rejections(uuid), openppwr_review_blockers(uuid, timestamptz), openppwr_covering_run(uuid, timestamptz)
  TO openppwr_app, openppwr_verifier, openppwr_security_owner;
GRANT SELECT ON rule_versions, assessment_input_changes, evidence_files, evidence_requirements, packaging, packaging_markets, packaging_markets_current,
  packaging_markets_active, assessment_runs, assessment_run_chunks, assessments, assessment_results, gaps TO openppwr_security_owner;

-- ---- the end of a run ----------------------------------------------------------------------------------------------------------
-- However a run ends, no proposal of it stays open, and it does not end as a success while one of its rejections stands.
CREATE FUNCTION openppwr_assessment_runs_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_counts jsonb;
BEGIN
  IF NEW.status NOT IN ('succeeded', 'incomplete', 'failed', 'cancelled') OR OLD.status IN ('succeeded', 'incomplete', 'failed', 'cancelled') THEN
    RETURN NEW;
  END IF;
  UPDATE assessments SET status = 'rejected' WHERE tenant_id = NEW.tenant_id AND run_id = NEW.id AND status = 'proposed';
  IF NEW.status = 'succeeded' AND EXISTS (SELECT 1 FROM openppwr_marked_rejections(NEW.tenant_id) m WHERE m.run_id = NEW.id) THEN
    RAISE EXCEPTION 'a run with a rejected proposal that was not replaced does not succeed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IN ('succeeded', 'incomplete') AND NOT EXISTS (SELECT 1 FROM assessment_run_chunks c WHERE c.tenant_id = NEW.tenant_id AND c.run_id = NEW.id AND c.status <> 'done') THEN
    NEW.planned_subjects := ARRAY(SELECT k FROM assessment_run_chunks c, unnest(c.subject_keys) AS k WHERE c.tenant_id = NEW.tenant_id AND c.run_id = NEW.id AND position(chr(31) IN k) > 0);
    NEW.packaging_answers := ARRAY(
      SELECT a.packaging_id || chr(31) || a.rule_id FROM assessments a JOIN rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.rule_id AND v.version = a.rule_version
       WHERE a.tenant_id = NEW.tenant_id AND a.subject_kind = 'packaging' AND coalesce(v.subject_kind, 'packaging') <> 'packaging'
         AND (a.run_id = NEW.id OR a.id IN (SELECT u FROM assessment_run_chunks c, unnest(c.unchanged_ids) AS u WHERE c.tenant_id = NEW.tenant_id AND c.run_id = NEW.id)));
  END IF;
  IF session_user = 'openppwr_verifier' THEN
    -- The counts of results are the database's own: what was promoted in this run and what was confirmed in it.
    SELECT coalesce(jsonb_object_agg(t.outcome, t.n), '{}'::jsonb) INTO v_counts FROM (
      SELECT u.outcome, sum(u.n)::int AS n FROM (
        SELECT r.outcome, count(*)::int AS n FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
         WHERE a.tenant_id = NEW.tenant_id AND a.run_id = NEW.id AND a.status IN ('completed', 'superseded') GROUP BY r.outcome
        UNION ALL
        SELECT c.key, c.value::int FROM jsonb_each_text(OLD.confirmed_outcomes) c) u GROUP BY u.outcome) t;
    NEW.outcome_counts := v_counts || jsonb_strip_nulls(jsonb_build_object('skipped', NEW.outcome_counts -> 'skipped', 'confirmed', NEW.outcome_counts -> 'confirmed'));
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_assessment_runs_end() FROM PUBLIC;
ALTER FUNCTION openppwr_assessment_runs_end() OWNER TO openppwr_security_owner;
CREATE TRIGGER assessment_runs_zz_end BEFORE UPDATE OF status ON assessment_runs
  FOR EACH ROW EXECUTE FUNCTION openppwr_assessment_runs_end();
-- The assessor changes no assessment itself; the end of its own failed run (above, as the owner) rejects what it proposed.
DROP TRIGGER assessments_assessor_refuse ON assessments;
CREATE TRIGGER assessments_assessor_refuse BEFORE UPDATE OR DELETE ON assessments
  FOR EACH ROW WHEN (session_user = 'openppwr_assessor' AND current_user <> 'openppwr_security_owner') EXECUTE FUNCTION openppwr_assessments_assessor_refuse();

CREATE FUNCTION openppwr_runs_verifier_limits() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' THEN RETURN NEW; END IF;
  IF NEW.verifier_heartbeat_at IS DISTINCT FROM OLD.verifier_heartbeat_at AND NEW.verifier_heartbeat_at > clock_timestamp() THEN
    RAISE EXCEPTION 'a heartbeat is not in the future' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NOT OLD.cancel_requested THEN
    RAISE EXCEPTION 'a run is cancelled when a person asked for it' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_runs_verifier_limits() FROM PUBLIC;
CREATE TRIGGER assessment_runs_verifier_limits BEFORE UPDATE ON assessment_runs FOR EACH ROW EXECUTE FUNCTION openppwr_runs_verifier_limits();

CREATE FUNCTION openppwr_freeze_verifier_limits() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' THEN RETURN NEW; END IF;
  IF NEW.heartbeat_at IS DISTINCT FROM OLD.heartbeat_at AND NEW.heartbeat_at > clock_timestamp() THEN
    RAISE EXCEPTION 'a heartbeat is not in the future' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id AND NEW.snapshot_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM review_snapshots s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.snapshot_id AND s.frozen_by = NEW.requested_by
          AND s.frozen_at >= date_trunc('milliseconds', NEW.requested_at)) THEN
    RAISE EXCEPTION 'a freeze job names the snapshot written for it' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_freeze_verifier_limits() FROM PUBLIC;
CREATE TRIGGER review_freeze_runs_verifier_limits BEFORE UPDATE ON review_freeze_runs FOR EACH ROW EXECUTE FUNCTION openppwr_freeze_verifier_limits();

-- ---- promotion: a newer assessment is not replaced by an older proposal ---------------------------------------------------------
CREATE OR REPLACE FUNCTION promote_openppwr_assessment_proposals(p_run uuid, p_decisions jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_count integer;
  v_named integer;
  v_ids uuid[];
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier promotes proposals' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tenant IS NULL OR openppwr_verifier_bound_run() IS DISTINCT FROM p_run OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'proposals are promoted inside the verification of their run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_decisions) <> 'array' THEN
    RAISE EXCEPTION 'decisions are an array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text) WHERE d.id IS NULL OR d.decision IS NULL OR d.decision NOT IN ('completed', 'rejected')) THEN
    RAISE EXCEPTION 'a proposal is completed or rejected' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT array_agg(DISTINCT d.id), count(DISTINCT d.id) INTO v_ids, v_named FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text);
  SELECT count(*) INTO v_count FROM assessments a WHERE a.tenant_id = v_tenant AND a.id = ANY (v_ids) AND a.run_id = p_run AND a.status = 'proposed';
  IF v_count <> v_named THEN
    RAISE EXCEPTION 'every proposal named is a proposal of the run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The lookups go through the primary key and the index of current assessments (see migration 115 for why the plan is forced this way).
  WITH named AS MATERIALIZED (SELECT DISTINCT d.id, d.decision FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text)),
       sel AS MATERIALIZED (
         SELECT n.id, CASE WHEN n.decision = 'completed' AND pr.prior_recorded > p.recorded_at THEN 'rejected' ELSE n.decision END AS decision,
                CASE WHEN n.decision = 'completed' AND NOT coalesce(pr.prior_recorded > p.recorded_at, false) THEN pr.prior END AS prior
           FROM named n
           CROSS JOIN LATERAL (SELECT x.subject_kind, x.subject_key, x.rule_id, x.recorded_at FROM assessments x WHERE x.tenant_id = v_tenant AND x.id = n.id) p
           CROSS JOIN LATERAL (
             SELECT (array_agg(a.id ORDER BY a.evaluated_at DESC, a.id DESC))[1] AS prior, max(a.recorded_at) AS prior_recorded FROM assessments a
              WHERE n.decision = 'completed' AND a.tenant_id = v_tenant AND a.subject_kind = p.subject_kind AND a.subject_key = p.subject_key AND a.rule_id = p.rule_id AND a.status = 'completed') pr),
       flipped AS (UPDATE assessments a SET status = 'superseded' WHERE a.tenant_id = v_tenant AND a.id = ANY (SELECT prior FROM sel WHERE prior IS NOT NULL) RETURNING a.id)
  UPDATE assessments a SET status = sel.decision, supersedes_id = sel.prior FROM sel WHERE a.tenant_id = v_tenant AND a.id = ANY (v_ids) AND a.id = sel.id;
  RETURN v_named;
END $$;

-- ---- confirmation: through one function ----------------------------------------------------------------------------------------
-- A pair is confirmed only in an incremental run, when the assessor of the run computed it and found it identical (`unchanged_ids`, which the verifier cannot write), for a rule
-- the run is about, and never while a rejection stands. A rule or a subject outside the scope of the run is never computed by the assessor and so never confirmed.
CREATE FUNCTION confirm_openppwr_assessments(p_run uuid, p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_run assessment_runs%ROWTYPE;
  v_done integer;
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier confirms assessments' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tenant IS NULL OR openppwr_verifier_bound_run() IS DISTINCT FROM p_run OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'assessments are confirmed inside the verification of a run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_run FROM assessment_runs WHERE tenant_id = v_tenant AND id = p_run FOR UPDATE;
  IF v_run.kind <> 'incremental' THEN
    RETURN 0; -- every other run proposes each pair, so nothing is confirmed in it
  END IF;
  WITH marked AS MATERIALIZED (SELECT m.subject_kind, m.subject_key, m.rule_id FROM openppwr_marked_rejections(v_tenant) m),
  chunk AS MATERIALIZED (
    -- Only the ids of this call: the chunks that wait hold many more, and each of them was looked up for every call.
    SELECT u.id FROM assessment_run_chunks c CROSS JOIN LATERAL unnest(c.unchanged_ids) AS u(id)
     WHERE c.tenant_id = v_tenant AND c.run_id = p_run AND c.status = 'done' AND c.verification_status = 'pending' AND u.id = ANY (p_ids)),
  chosen AS (
    SELECT a.id, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
     WHERE a.tenant_id = v_tenant AND a.id = ANY (p_ids) AND a.status = 'completed'
       AND a.id IN (SELECT id FROM chunk)
       AND (v_run.scope -> 'ruleIds' IS NULL OR jsonb_array_length(v_run.scope -> 'ruleIds') = 0 OR v_run.scope -> 'ruleIds' ? a.rule_id)
       AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = v_tenant AND n.run_id = p_run AND n.status = 'proposed' AND n.subject_kind = a.subject_kind AND n.subject_key = a.subject_key AND n.rule_id = a.rule_id)
       AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = v_tenant AND n.subject_kind = a.subject_kind AND n.subject_key = a.subject_key AND n.rule_id = a.rule_id AND n.status = 'completed'
                          AND (n.evaluated_at, n.id) > (a.evaluated_at, a.id))
       AND NOT EXISTS (SELECT 1 FROM marked m WHERE m.subject_kind = a.subject_kind AND m.subject_key = a.subject_key AND m.rule_id = a.rule_id)),
  confirmed AS (
    UPDATE assessments a SET confirmed_at = date_trunc('milliseconds', v_run.basis_at) FROM chosen WHERE a.tenant_id = v_tenant AND a.id = chosen.id RETURNING chosen.outcome),
  tally AS (SELECT outcome, count(*)::int AS n FROM confirmed GROUP BY outcome),
  stored AS (
    UPDATE assessment_runs SET confirmed_outcomes = (
        SELECT coalesce(jsonb_object_agg(merged.key, merged.total), '{}'::jsonb) FROM (
          SELECT both_sets.key, sum(both_sets.value)::int AS total FROM (
            SELECT e.key, e.value::int AS value FROM jsonb_each_text(v_run.confirmed_outcomes) e
            UNION ALL SELECT t.outcome, t.n FROM tally t) both_sets GROUP BY both_sets.key) merged)
     WHERE tenant_id = v_tenant AND id = p_run RETURNING 1)
  SELECT coalesce((SELECT sum(n) FROM tally), 0)::int INTO v_done FROM stored;
  RETURN coalesce(v_done, 0);
END $$;
ALTER FUNCTION confirm_openppwr_assessments(uuid, uuid[]) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION confirm_openppwr_assessments(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_openppwr_assessments(uuid, uuid[]) TO openppwr_verifier;
REVOKE UPDATE (confirmed_at) ON assessments FROM openppwr_verifier;
GRANT UPDATE ON assessment_runs TO openppwr_security_owner;

-- ---- gaps: through one function ------------------------------------------------------------------------------------------------
-- The verifier keeps the right to lock a gap (a column grant) and changes none itself.
REVOKE UPDATE ON gaps FROM openppwr_verifier;
GRANT UPDATE (updated_at) ON gaps TO openppwr_verifier;

CREATE FUNCTION update_openppwr_gaps(p_updates jsonb) RETURNS SETOF text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' OR openppwr_verifier_bound_run() IS NULL OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'gaps are changed inside the verification of a run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    UPDATE gaps g SET current_assessment_id = coalesce(t.assessment_id, g.current_assessment_id), rule_version = coalesce(t.rule_version, g.rule_version),
           status = t.status, history = t.history, updated_at = coalesce(t.updated_at, now())
      FROM jsonb_to_recordset(p_updates) AS t(id text, assessment_id uuid, rule_version text, status text, history jsonb, updated_at timestamptz)
     WHERE g.tenant_id = openppwr_current_tenant() AND g.id = t.id
    RETURNING g.id;
END $$;
ALTER FUNCTION update_openppwr_gaps(jsonb) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION update_openppwr_gaps(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_openppwr_gaps(jsonb) TO openppwr_verifier;
GRANT UPDATE ON gaps TO openppwr_security_owner;
-- the guard of 116 runs inside the function: what its two link predicates read
GRANT SELECT ON packaging_epr_references, packaging_epr_references_current, epr_report_submissions, epr_report_submissions_current, packaging_market_quantities,
  packaging_market_quantities_current, producer_epr_status, producer_epr_status_current, national_producer_register_facts, national_producer_register_facts_current
  TO openppwr_security_owner;
GRANT EXECUTE ON FUNCTION openppwr_producer_pair_linked(uuid, uuid, text), openppwr_producer_year_possible(uuid, uuid, text, integer, date),
  openppwr_result_fails(jsonb, text), openppwr_subject_key(text, jsonb), openppwr_current_tenant() TO openppwr_security_owner;

CREATE FUNCTION openppwr_gaps_verifier_limits() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.owner_id IS NOT NULL OR NEW.remediation_notes IS NOT NULL OR coalesce(NEW.remediation_evidence_ids, '[]'::jsonb) <> '[]'::jsonb THEN
      RAISE EXCEPTION 'a new gap carries nothing a person writes' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF current_user <> 'openppwr_security_owner' THEN
      RAISE EXCEPTION 'a gap is changed through the function of the database' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = OLD.status AND NEW.current_assessment_id IS NOT DISTINCT FROM OLD.current_assessment_id
       AND (NEW.history IS DISTINCT FROM OLD.history OR NEW.rule_version IS DISTINCT FROM OLD.rule_version) THEN
      RAISE EXCEPTION 'the history and rule of a gap change with its status or assessment only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM assessments a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.current_assessment_id AND a.rule_version = NEW.rule_version) THEN
      RAISE EXCEPTION 'the rule version of a gap is the one of its assessment' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.rule_version IS DISTINCT FROM OLD.rule_version
     AND NOT EXISTS (SELECT 1 FROM assessments a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.current_assessment_id AND a.rule_version = NEW.rule_version) THEN
    RAISE EXCEPTION 'the rule version of a gap is the one of its assessment' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_gaps_verifier_limits() FROM PUBLIC;
CREATE TRIGGER gaps_verifier_limits BEFORE INSERT OR UPDATE ON gaps FOR EACH ROW EXECUTE FUNCTION openppwr_gaps_verifier_limits();

-- ---- evidence requirements: only the ones the data justifies ------------------------------------------------------------------
-- The verifier raises the requirements of the rules it evaluates. It may name the supplier of the packaging or of a component of an approved bill of materials, and an
-- evidence type the rule version asks for, never another supplier (who would then see the packaging).
CREATE FUNCTION openppwr_requirements_verifier_limits() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' THEN RETURN NEW; END IF;
  IF NEW.status <> 'required'
     OR NOT EXISTS (SELECT 1 FROM rule_versions r WHERE r.tenant_id = NEW.tenant_id AND r.rule_id = NEW.rule_id AND r.version = NEW.rule_version AND r.required_evidence ? NEW.evidence_type)
     OR NOT (EXISTS (SELECT 1 FROM packaging p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.packaging_id AND p.supplier_id = NEW.supplier_id)
             OR EXISTS (SELECT 1 FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
                         WHERE b.tenant_id = NEW.tenant_id AND b.packaging_id = NEW.packaging_id AND b.status = 'approved' AND c.supplier_id = NEW.supplier_id)) THEN
    RAISE EXCEPTION 'a requirement names a supplier and an evidence type the data and the rule give' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_requirements_verifier_limits() FROM PUBLIC;
CREATE TRIGGER evidence_requirements_verifier_limits BEFORE INSERT ON evidence_requirements FOR EACH ROW EXECUTE FUNCTION openppwr_requirements_verifier_limits();

-- ---- an audit event about a result says what the database holds ----------------------------------------------------------------
CREATE FUNCTION openppwr_audit_verifier_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user = 'openppwr_verifier' AND NEW.action = 'assessment.completed' AND NOT EXISTS (
       SELECT 1 FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
        -- The id is compared as a uuid, so that the primary key answers: with a cast of the column the results of the run are read for every event.
        -- Only the canonical text of a uuid is cast, as only that text could match the column before.
        WHERE a.tenant_id = NEW.tenant_id AND a.status = 'completed'
          AND a.id = CASE WHEN NEW.entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NEW.entity_id::uuid END
          AND a.run_id::text = substring(current_setting('openppwr.assessor_run', true) from '^verification:(.*)$')
          AND r.outcome = NEW.payload ->> 'outcome' AND a.rule_id = NEW.payload ->> 'ruleId' AND a.rule_version = NEW.payload ->> 'ruleVersion') THEN
    RAISE EXCEPTION 'the event of a result names the result that is in force' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_audit_verifier_result() FROM PUBLIC;
ALTER FUNCTION openppwr_audit_verifier_result() OWNER TO openppwr_security_owner;
CREATE TRIGGER audit_events_verifier_result BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION openppwr_audit_verifier_result();

-- ---- the gate of a review snapshot ---------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_review_snapshots_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_block text;
BEGIN
  IF session_user NOT IN ('openppwr_app', 'openppwr_verifier') THEN RETURN NEW; END IF;
  IF session_user = 'openppwr_verifier' THEN
    IF NEW.snapshot ->> 'schemaVersion' IS DISTINCT FROM '2.0.0' OR NEW.snapshot ->> 'locale' IS DISTINCT FROM NEW.locale
       OR abs(extract(epoch FROM (now() - NEW.frozen_at))) > 3600 OR (NEW.snapshot ->> 'frozenAt')::timestamptz IS DISTINCT FROM NEW.frozen_at
       OR NEW.snapshot ->> 'generatedAt' IS DISTINCT FROM NEW.snapshot ->> 'frozenAt' THEN
      RAISE EXCEPTION 'a review of the freeze is in schema 2.0.0, in its language and of this instant' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.frozen_by IS DISTINCT FROM (SELECT f.requested_by FROM review_freeze_runs f WHERE f.tenant_id = NEW.tenant_id
         AND f.id::text = substring(current_setting('openppwr.assessor_run', true) from '^freeze:(.*)$')) THEN
      RAISE EXCEPTION 'a review is frozen for the person who asked for it' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.snapshot -> 'auditVerification' ->> 'head' IS DISTINCT FROM openppwr_audit_chain_head(NEW.tenant_id) OR NEW.snapshot -> 'auditVerification' -> 'valid' IS DISTINCT FROM 'true'::jsonb
       OR (NEW.snapshot -> 'auditVerification' ->> 'count')::bigint IS DISTINCT FROM (SELECT count(*) FROM audit_events e WHERE e.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'a review states the audit chain it was frozen at: its head and length' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  SELECT b.kind || ' ' || coalesce(b.packaging_id, b.subject_key, '') || ' ' || b.rule_id INTO v_block FROM openppwr_review_blockers(NEW.tenant_id, now()) b LIMIT 1;
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'a review is not frozen while something blocks it: %', v_block USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_review_snapshots_gate() FROM PUBLIC;
ALTER FUNCTION openppwr_review_snapshots_gate() OWNER TO openppwr_security_owner;
GRANT SELECT ON review_freeze_runs, audit_events TO openppwr_security_owner;
GRANT EXECUTE ON FUNCTION openppwr_audit_chain_head(uuid) TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_zz_gate BEFORE INSERT ON review_snapshots FOR EACH ROW EXECUTE FUNCTION openppwr_review_snapshots_gate();

-- ---- the record of a freeze holds the whole review ------------------------------------------------------------------------------
ALTER TABLE review_snapshot_basis DROP CONSTRAINT review_snapshot_basis_kind_check;
ALTER TABLE review_snapshot_basis ADD CONSTRAINT review_snapshot_basis_kind_check
  CHECK (kind IN ('assessment', 'gap', 'organization', 'packaging', 'assessment_time', 'packaging_line', 'rule', 'rule_in_force', 'evidence', 'annex'));

CREATE FUNCTION review_snapshot_record_sections() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'assessment_time', a.id::text, jsonb_build_object('id', a.id, 'evaluatedAt', a.evaluated_at)
    FROM assessments a WHERE a.tenant_id = NEW.tenant_id AND a.status = 'completed';
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'packaging_line', p.id || chr(31) || b.id::text || chr(31) || coalesce(l.component_id::text, ''), jsonb_build_object(
      'id', p.id, 'name', p.name, 'packaging_type', p.packaging_type, 'country', p.country, 'supplier_id', p.supplier_id, 'recycled_content_pct', p.recycled_content_pct,
      'supplier_name', s.name, 'bom_id', b.id, 'bom_version', b.version, 'component_id', l.component_id, 'quantity', l.quantity, 'component_name', c.name,
      'mass_g', c.mass_g, 'material_id', c.material_id, 'material_name', m.name, 'material_family', m.family)
    FROM packaging p JOIN suppliers s ON s.tenant_id = p.tenant_id AND s.id = p.supplier_id
    JOIN boms b ON b.tenant_id = p.tenant_id AND b.packaging_id = p.id AND b.status = 'approved'
    LEFT JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
    LEFT JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
    LEFT JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
   WHERE p.tenant_id = NEW.tenant_id
  ON CONFLICT DO NOTHING;
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'rule', r.rule_id || chr(31) || r.version, jsonb_build_object(
      'rule_id', r.rule_id, 'version', r.version, 'source_reference', r.source_reference, 'publication_date', r.publication_date, 'effective_from', r.effective_from,
      'effective_to', r.effective_to, 'lifecycle_status', r.lifecycle_status, 'reviewer_status', r.reviewer_status, 'required_inputs', r.required_inputs,
      'required_evidence', r.required_evidence, 'applicability', r.applicability, 'checks', r.checks, 'packageFormat', k.schema_version)
    FROM rule_versions r LEFT JOIN rule_packages k ON k.tenant_id = r.tenant_id AND k.package_id = r.package_id AND k.package_version = r.package_version
   WHERE r.tenant_id = NEW.tenant_id;
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'rule_in_force', f.rule_id, jsonb_build_object('ruleId', f.rule_id, 'version', f.version)
    FROM openppwr_rules_in_force(NEW.tenant_id, NEW.frozen_at) f;
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'evidence', e.id::text || chr(31) || e.version::text, to_jsonb(e)
    FROM evidence_files e WHERE e.tenant_id = NEW.tenant_id AND e.scan_status = 'clean' AND e.review_status = 'accepted';
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'annex', v.packaging_id, jsonb_build_object('packagingId', v.packaging_id,
      'technicalDocumentationVersion', max(v.documentation), 'declarationVersion', max(v.declaration))
    FROM (SELECT t.packaging_id, t.version::int AS documentation, NULL::int AS declaration FROM technical_documentation t WHERE t.tenant_id = NEW.tenant_id
          UNION ALL SELECT d.packaging_id, NULL, d.version::int FROM eu_declarations_of_conformity d WHERE d.tenant_id = NEW.tenant_id) v
   GROUP BY v.packaging_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_snapshot_record_sections() FROM PUBLIC;
ALTER FUNCTION review_snapshot_record_sections() OWNER TO openppwr_security_owner;
GRANT SELECT ON bom_lines, components, materials, rule_packages, technical_documentation, eu_declarations_of_conformity, suppliers, boms TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_record_sections AFTER INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_record_sections();

-- The comparison of migration 118 looks at the four kinds it was written for; the further kinds are compared by the builder of the dossier.
DO $narrow$
DECLARE
  v_definition text := pg_get_functiondef('openppwr_snapshot_basis_differences(uuid)'::regprocedure);
  v_from text := 'WHERE b.snapshot_id = p_snapshot AND b.tenant_id = openppwr_current_tenant()';
BEGIN
  IF position(v_from IN v_definition) = 0 THEN RAISE EXCEPTION 'the comparison of migration 118 is not as expected'; END IF;
  EXECUTE replace(v_definition, v_from, v_from || ' AND b.kind IN (''assessment'', ''gap'', ''organization'', ''packaging'')');
END $narrow$;

-- Proposals left open by a run that has ended are rejected (none is written by the released code).
UPDATE assessments a SET status = 'rejected' FROM assessment_runs r
 WHERE a.status = 'proposed' AND r.tenant_id = a.tenant_id AND r.id = a.run_id AND r.status IN ('succeeded', 'incomplete', 'failed', 'cancelled');

COMMIT;
