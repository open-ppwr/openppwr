-- SPDX-License-Identifier: Apache-2.0
-- 116: a gap of a producer is superseded when the producer is no longer linked, not when some market in the country was withdrawn; an unchanged failing result
-- reopens a gap that was superseded.
--
-- Migration 115 let the verifier supersede the gap of a producer in a country or a producer and year when any market in that country was withdrawn. That did not
-- cover the ordinary correction of data: a reference corrected from one producer to another, or a corrected date of registration, ends the subject while no market is
-- withdrawn, so the gap stayed open for ever and held back the review; and it let a gap of one producer end because of another producer's withdrawn market. The test is
-- now the subject's own: no packaging links the producer to a recorded market in the country (operator_market), and for a year in addition no report, no quantity
-- and no full year of registration remains (operator_market_year). The year test is an over-approximation of what the product computes (it allows a year the product
-- might not generate), so a gap is never ended that a subject still carries.
--
-- A gap is reopened by the verifier from an assessment it CONFIRMED in the run (an unchanged result at an incremental run): the assessment need not be written
-- by the run, it must have been confirmed at or after the basis time of the run (the verifier writes it to the millisecond).

BEGIN;

CREATE FUNCTION openppwr_producer_pair_linked(p_tenant uuid, p_operator uuid, p_country text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM packaging_epr_references_current r
      JOIN packaging_markets_current m ON m.tenant_id = r.tenant_id AND m.packaging_id = r.packaging_id AND m.country_code = r.country_code
     WHERE r.tenant_id = p_tenant AND r.producer_operator_id = p_operator AND r.country_code = p_country AND m.origin <> 'backfilled_from_legacy_country_2_0_0')
$$;

CREATE FUNCTION openppwr_producer_year_possible(p_tenant uuid, p_operator uuid, p_country text, p_year integer, p_day date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM epr_report_submissions_current s WHERE s.tenant_id = p_tenant AND s.operator_id = p_operator AND s.country_code = p_country AND s.reporting_year = p_year)
      OR EXISTS (SELECT 1 FROM packaging_market_quantities_current q
                  WHERE q.tenant_id = p_tenant AND q.country_code = p_country AND EXTRACT(YEAR FROM q.period_start)::integer = p_year
                    AND EXISTS (SELECT 1 FROM packaging_epr_references_current r JOIN packaging_markets_current m ON m.tenant_id = r.tenant_id AND m.packaging_id = r.packaging_id AND m.country_code = r.country_code
                                 WHERE r.tenant_id = p_tenant AND r.packaging_id = q.packaging_id AND r.producer_operator_id = p_operator AND r.country_code = p_country
                                   AND m.origin <> 'backfilled_from_legacy_country_2_0_0'))
      OR EXISTS (SELECT 1 FROM producer_epr_status_current st
                   JOIN national_producer_register_facts_current f ON f.tenant_id = st.tenant_id AND f.country_code = st.country_code
                  WHERE st.tenant_id = p_tenant AND st.operator_id = p_operator AND st.country_code = p_country AND st.registration_state = 'registered' AND st.registered_on IS NOT NULL
                    AND f.register_established IS TRUE AND f.operational_from IS NOT NULL AND f.operational_from <= p_day
                    AND p_year BETWEEN EXTRACT(YEAR FROM greatest(st.registered_on, f.operational_from))::integer + (CASE WHEN to_char(greatest(st.registered_on, f.operational_from), 'MM-DD') = '01-01' THEN 0 ELSE 1 END)
                                   AND EXTRACT(YEAR FROM p_day)::integer - (CASE WHEN p_day > make_date(EXTRACT(YEAR FROM p_day)::integer, 6, 1) THEN 1 ELSE 2 END))
$$;
REVOKE ALL ON FUNCTION openppwr_producer_pair_linked(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION openppwr_producer_year_possible(uuid, uuid, text, integer, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_producer_pair_linked(uuid, uuid, text) TO openppwr_verifier, openppwr_security_owner;
GRANT EXECUTE ON FUNCTION openppwr_producer_year_possible(uuid, uuid, text, integer, date) TO openppwr_verifier, openppwr_security_owner;

-- The gap guard of 115 with the two changes above.
CREATE OR REPLACE FUNCTION openppwr_gaps_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
  v_explanation jsonb;
  v_fails boolean;
  v_judged boolean;
  v_withdrawn boolean;
BEGIN
  IF session_user NOT IN ('openppwr_assessor', 'openppwr_verifier') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_run := CASE session_user WHEN 'openppwr_verifier' THEN openppwr_verifier_bound_run() ELSE openppwr_assessor_bound_run() END;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a gap is not deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at INTO v_basis FROM assessment_runs WHERE id = v_run AND tenant_id = openppwr_current_tenant();
  IF v_run IS NULL OR v_basis IS NULL THEN
    RAISE EXCEPTION 'a gap is written inside an assessment run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'status' - 'history' - 'updated_at' - 'current_assessment_id' - 'rule_version' - 'subject_key')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'history' - 'updated_at' - 'current_assessment_id' - 'rule_version' - 'subject_key') THEN
      RAISE EXCEPTION 'the identity, owner and remediation of a gap are not the service''s to change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.history IS DISTINCT FROM (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(NEW.history) WITH ORDINALITY AS t(e, o) WHERE o <= jsonb_array_length(OLD.history)) THEN
      RAISE EXCEPTION 'the history of a gap only grows' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('open', 'closed', 'reopened', 'superseded') THEN
      RAISE EXCEPTION 'a gap is assigned and remediated by people, not by a service' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.current_assessment_id IS NOT DISTINCT FROM OLD.current_assessment_id THEN
      RETURN NEW;
    END IF;
    IF NEW.status = 'superseded' THEN
      v_judged := EXISTS (SELECT 1 FROM assessments a WHERE a.run_id = v_run AND a.tenant_id = NEW.tenant_id AND a.rule_id = NEW.rule_id AND a.status = 'completed' AND a.subject_kind = NEW.subject_kind AND NOT EXISTS (SELECT 1 FROM assessment_results x, jsonb_array_elements(x.explanation) e WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id AND e ->> 'code' = ANY (ARRAY['subject_unassigned', 'subject_assigned', 'market_outside_union', 'market_withdrawn', 'not_a_first_market', 'no_plastic', 'exempt', 'no_full_year_due'])));
      -- A gap is superseded when the rule in force judges another kind of subject, or when its subject has ended and nobody can close it, and the record says so:
      --   packaging_market        the market of the packaging was withdrawn and stands no longer;
      --   operator_market         no packaging links this producer to a recorded market in the country any more (a reference corrected to another producer, a market
      --                           record replaced); a market withdrawn in the country is not that, the subject stays and its rules judge the past;
      --   operator_market_year    the same, or no source of the year remains: no report, no quantity and no full year of registration (a corrected date of registration).
      -- A subject that vanished because a record is missing is not covered: the gap stays and the packaging has its own UNKNOWN result.
      v_withdrawn := (NEW.subject_kind = 'packaging_market'
          AND EXISTS (SELECT 1 FROM packaging_markets_current m WHERE m.tenant_id = NEW.tenant_id AND m.origin <> 'backfilled_from_legacy_country_2_0_0' AND m.packaging_id = NEW.subject ->> 'packagingId'
                         AND m.country_code = NEW.subject ->> 'country' AND m.withdrawn_on IS NOT NULL AND m.withdrawn_on <= (v_basis AT TIME ZONE 'UTC')::date)
          AND NOT EXISTS (SELECT 1 FROM packaging_markets_active m WHERE m.tenant_id = NEW.tenant_id AND m.packaging_id = NEW.subject ->> 'packagingId' AND m.country_code = NEW.subject ->> 'country'))
        OR (NEW.subject_kind IN ('operator_market', 'operator_market_year')
          AND NOT openppwr_producer_pair_linked(NEW.tenant_id, (NEW.subject ->> 'operatorId')::uuid, NEW.subject ->> 'country'))
        OR (NEW.subject_kind = 'operator_market_year'
          AND NOT openppwr_producer_year_possible(NEW.tenant_id, (NEW.subject ->> 'operatorId')::uuid, NEW.subject ->> 'country', (NEW.subject ->> 'year')::integer, (v_basis AT TIME ZONE 'UTC')::date));
      IF NOT v_withdrawn AND (v_judged OR NOT EXISTS (SELECT 1 FROM assessments a WHERE a.run_id = v_run AND a.tenant_id = NEW.tenant_id AND a.rule_id = NEW.rule_id AND a.status = 'completed' AND a.subject_kind <> NEW.subject_kind AND NOT EXISTS (SELECT 1 FROM assessment_results x, jsonb_array_elements(x.explanation) e WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id AND e ->> 'code' = ANY (ARRAY['subject_unassigned', 'subject_assigned', 'market_outside_union', 'market_withdrawn', 'not_a_first_market', 'no_plastic', 'exempt', 'no_full_year_due'])))) THEN
        RAISE EXCEPTION 'a gap is superseded only when the rule in force judges another kind of subject, the market of its subject was withdrawn, or the producer of its subject is no longer linked in the country' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
  ELSIF NEW.status <> 'open' THEN
    RAISE EXCEPTION 'a new gap is open' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT r.explanation INTO v_explanation
    FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.current_assessment_id AND (a.run_id = v_run OR a.confirmed_at >= date_trunc('milliseconds', v_basis)) AND a.status = 'completed'
     AND a.rule_id = NEW.rule_id AND a.subject_kind = NEW.subject_kind AND a.subject_key = openppwr_subject_key(NEW.subject_kind, NEW.subject);
  IF v_explanation IS NULL THEN
    RAISE EXCEPTION 'a gap points at a valid assessment of this run, of its rule and of its subject' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_fails := openppwr_result_fails(v_explanation, NEW.deduplication_key);
  IF NEW.status = 'closed' THEN
    IF v_fails THEN
      RAISE EXCEPTION 'a gap whose cause still fails is not closed' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NOT v_fails THEN
    RAISE EXCEPTION 'an open gap names a failed check of the assessment it points at' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
