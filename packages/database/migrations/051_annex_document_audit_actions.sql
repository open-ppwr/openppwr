-- SPDX-License-Identifier: Apache-2.0
-- 051 — audit actions for the Annex VII and Annex VIII documents.
--
-- Migration 049 created the tables of the technical documentation (Annex VII) and of the EU declaration of
-- conformity with its signature record (Annex VIII). This migration registers the three acts the API records
-- when it writes to them, so that the audit chain can carry them. Without a registered pattern
-- `append_openppwr_audit_event` refuses the act, and a write that cannot be audited cannot be allowed.
--
-- The registry is the table migration 024 created, not the one migration 023 created: the columns are
-- `action_pattern` and `allowed_principal`, the key is both of them, and there is no description column. The
-- registry answers one question - which principal may record which act - and nothing else belongs beside it.
-- The shape of the insert follows section 4 of migration 050.
--
-- Names follow the convention of migrations 048 and 050: `<entity>.<thing>_<what happened>`, stated as something
-- that has already happened, because an audit chain records what was done and not what was asked for.
--
--   packaging.technical_documentation_recorded     a version of the technical documentation was recorded
--   packaging.declaration_of_conformity_recorded   a version of the declaration was recorded
--   packaging.declaration_signature_recorded       somebody recorded having signed one version of a declaration
--
-- Only the application role records them. The payloads carry identifiers, counts and enumerations: not the
-- wording of a document, and not the name of the person who signed, because the chain cannot be erased.
--
-- Expand-only: three rows in one table, nothing altered or removed.

BEGIN;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.technical_documentation_recorded', 'openppwr_app'),
  ('packaging.declaration_of_conformity_recorded', 'openppwr_app'),
  ('packaging.declaration_signature_recorded', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- The assertion states the shape this migration depends on and proves the rows are there. The worker principal
-- must not be able to record any of them: a pattern registered for two principals would let a background
-- process write an act that only a person's request is meant to produce.
DO $$
DECLARE
  registered integer;
  elsewhere integer;
BEGIN
  SELECT count(*) INTO registered
  FROM audit_action_registry
  WHERE allowed_principal = 'openppwr_app'
    AND action_pattern IN (
      'packaging.technical_documentation_recorded',
      'packaging.declaration_of_conformity_recorded',
      'packaging.declaration_signature_recorded');
  IF registered <> 3 THEN
    RAISE EXCEPTION 'expected the three annex document acts registered for openppwr_app, found %', registered;
  END IF;

  SELECT count(*) INTO elsewhere
  FROM audit_action_registry
  WHERE allowed_principal <> 'openppwr_app'
    AND action_pattern IN (
      'packaging.technical_documentation_recorded',
      'packaging.declaration_of_conformity_recorded',
      'packaging.declaration_signature_recorded');
  IF elsewhere <> 0 THEN
    RAISE EXCEPTION 'an annex document act is registered for a principal other than openppwr_app (% rows)', elsewhere;
  END IF;
END
$$;

COMMIT;
