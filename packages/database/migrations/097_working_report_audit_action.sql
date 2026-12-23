-- The working report (an incomplete, unfrozen overview of results and gaps) writes one audit event per report: the action, the
-- format, the language and counts, never the content. It stores nothing else: no table, no snapshot, no artifact.

BEGIN;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('working_report.generated', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern = 'working_report.generated') THEN
    RAISE EXCEPTION 'the working report audit action is not registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
