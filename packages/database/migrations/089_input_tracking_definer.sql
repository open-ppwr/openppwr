-- R2b-07: the application role could move the change marker back (UPDATE on assessment_input_changes), which is what the freeze
-- compares an assessment with. The marker is written only by the trigger function; the function now runs with the rights of the
-- security owner (fixed search_path, no PUBLIC execute), and the application, worker and maintenance roles keep SELECT only.

BEGIN;

ALTER FUNCTION track_assessment_input_change() SECURITY DEFINER;
ALTER FUNCTION track_assessment_input_change() SET search_path = public, pg_temp;
ALTER FUNCTION track_assessment_input_change() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION track_assessment_input_change() FROM PUBLIC;

REVOKE INSERT, UPDATE ON assessment_input_changes FROM openppwr_app, openppwr_worker, openppwr_maintenance;
GRANT SELECT ON assessment_input_changes TO openppwr_app, openppwr_worker, openppwr_maintenance;

COMMIT;
