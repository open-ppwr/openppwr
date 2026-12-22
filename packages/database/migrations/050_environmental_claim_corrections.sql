-- 050: an environmental claim can be corrected and it can be withdrawn.
--
-- Until this migration neither was possible. The table had no way to supersede a row and the application role
-- holds no UPDATE or DELETE on it, so a claim entered with a wrong figure, a wrong scope or a typo stayed as it
-- was, and the only remedy was an administrator writing to the database by hand. That is worse for an operator
-- than the feature being absent: the product asked them to record a statement they make on the market, offered
-- no way to take it back, and left the gap it produced open against them.
--
-- Two mechanisms, because a correction and a withdrawal are different events and collapsing them would lose
-- which one happened:
--
--   correction  a new row naming the row it replaces, exactly as a corrected laboratory result does
--   withdrawal  a row in a second table naming the claim no longer made
--
-- A withdrawal cannot be expressed as a correction to nothing: `claim_text` is NOT NULL with a minimum length,
-- deliberately, because a claim with no text is not a claim. Forcing a withdrawal through the supersede path
-- would have meant inventing a sentinel text, and a sentinel in a column of free text written by operators is a
-- value somebody will one day type by accident.
--
-- Both are append-only. Nothing here grants UPDATE or DELETE, and nothing here deletes: the superseded claim
-- and the withdrawn claim both stay, visible as what they were, which is the reason the owner weighed keeping
-- the table immutable in the first place. An environmental claim is a statement made on a market and its record
-- has evidentiary value. The decision taken on 2026-12-21 was that the value survives if the earlier statement
-- remains readable and marked as replaced or withdrawn - what does not survive is requiring database access to
-- fix a typo.
--
-- Consequence for assessment, and it is intended: correcting or withdrawing a claim makes the review attestation
-- stale, so Article 14 answers UNKNOWN until the claims are reviewed again. Changing what is claimed changes what
-- the reviewer attested to, and a review that predates the change is not a review of what the packaging now says.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. Corrections.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging_environmental_claims ADD COLUMN supersedes_id uuid;

COMMENT ON COLUMN packaging_environmental_claims.supersedes_id IS
  'The claim this row replaces, which must belong to the same packaging. Null for an original claim.';

-- The superseded claim must belong to the same packaging. Expressed as a foreign key over (id, packaging_id)
-- rather than checked in the handler, so a correction cannot be pointed at another packaging's claim by any
-- route, present or future. This is the same shape the heavy-metal and PFAS results use, where the tuple also
-- carries the component and the metal.
ALTER TABLE packaging_environmental_claims
  ADD CONSTRAINT packaging_environmental_claims_identity UNIQUE (tenant_id, id, packaging_id);

ALTER TABLE packaging_environmental_claims
  ADD CONSTRAINT packaging_environmental_claims_supersedes_same_packaging
  FOREIGN KEY (tenant_id, supersedes_id, packaging_id)
  REFERENCES packaging_environmental_claims (tenant_id, id, packaging_id);

ALTER TABLE packaging_environmental_claims
  ADD CONSTRAINT packaging_environmental_claims_not_self_superseding
  CHECK (supersedes_id IS NULL OR supersedes_id <> id);

-- A claim is superseded at most once. Without this a correction could be applied twice from two sessions and
-- both corrections would read as current, which would leave the assessment counting one claim as two.
CREATE UNIQUE INDEX packaging_environmental_claims_supersedes_once
  ON packaging_environmental_claims (tenant_id, supersedes_id)
  WHERE supersedes_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Withdrawals.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_environmental_claim_withdrawals (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  claim_id uuid NOT NULL,
  -- Why the claim is no longer made. Required: a withdrawal with no stated reason tells a later reader that
  -- somebody changed their mind and nothing else, and this table exists to be read years afterwards.
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  withdrawn_by uuid NOT NULL,
  -- clock_timestamp(), not now(): a withdrawal and the claim it withdraws can be written in one transaction,
  -- and now() would give them the same instant, which the review-staleness comparison reads as no change.
  withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES packaging_environmental_claims (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT packaging_environmental_claim_withdrawals_not_self CHECK (claim_id <> id)
);

COMMENT ON TABLE packaging_environmental_claim_withdrawals IS
  'Article 14: a claim the operator no longer makes. Append-only; the claim itself is kept and is not deleted.';

-- Withdrawn at most once, for the same reason a claim is superseded at most once.
CREATE UNIQUE INDEX packaging_environmental_claim_withdrawals_once
  ON packaging_environmental_claim_withdrawals (tenant_id, claim_id);

ALTER TABLE packaging_environmental_claim_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_environmental_claim_withdrawals FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON packaging_environmental_claim_withdrawals
  USING (tenant_id = current_setting('openppwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('openppwr.tenant_id', true)::uuid);

REVOKE ALL ON packaging_environmental_claim_withdrawals FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_environmental_claim_withdrawals TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Reading the claims that still stand.
-- ---------------------------------------------------------------------------------------------------------
--
-- A claim is current when nothing supersedes it and nothing withdraws it. The view exists so that every reader
-- applies the same definition: the assessment, the API and anything written later. The alternative - each
-- caller writing its own NOT EXISTS - is how one of them ends up counting a corrected claim twice, and the
-- Article 14 rules count claims, so a double count becomes a finding against the operator.

CREATE VIEW packaging_environmental_claims_current WITH (security_invoker = true) AS
  SELECT c.*
    FROM packaging_environmental_claims c
   WHERE NOT EXISTS (
           SELECT 1 FROM packaging_environmental_claims s
            WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id)
     AND NOT EXISTS (
           SELECT 1 FROM packaging_environmental_claim_withdrawals w
            WHERE w.tenant_id = c.tenant_id AND w.claim_id = c.id);

COMMENT ON VIEW packaging_environmental_claims_current IS
  'Environmental claims that still stand: not superseded by a correction and not withdrawn.';

REVOKE ALL ON packaging_environmental_claims_current FROM PUBLIC;
GRANT SELECT ON packaging_environmental_claims_current TO openppwr_app;

CREATE INDEX packaging_environmental_claims_by_supersedes
  ON packaging_environmental_claims (tenant_id, supersedes_id)
  WHERE supersedes_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

-- The registry is the table migration 024 created, not the one migration 023 created: the column is
-- `action_pattern` and the only other column is `allowed_principal`. There is nowhere to put a description,
-- and that is deliberate — the registry answers one question, which principal may record which act, and a
-- free-text column beside it would be a second place to look for the answer.
--
-- The names follow the acts migration 048 registered: `<entity>.<thing>_<what happened>`, stated as something
-- that has already happened, because an audit chain records what was done and not what was asked for.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.environmental_claim_corrected', 'openppwr_app'),
  ('packaging.environmental_claim_withdrawn', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Assertions.
-- ---------------------------------------------------------------------------------------------------------

-- Section 4 carried no assertion when this migration was first written, and its insert named columns of a
-- table that migration 024 had replaced. The migration failed loudly, which is the right outcome, but nothing
-- here said which shape it depended on. This states it.
DO $$
DECLARE
  registered integer;
BEGIN
  SELECT count(*) INTO registered
  FROM audit_action_registry
  WHERE allowed_principal = 'openppwr_app'
    AND action_pattern IN ('packaging.environmental_claim_corrected', 'packaging.environmental_claim_withdrawn');
  IF registered <> 2 THEN
    RAISE EXCEPTION 'expected both claim correction acts registered for openppwr_app, found %', registered;
  END IF;
END
$$;
-- ---------------------------------------------------------------------------------------------------------
--
-- The constraints above are the whole protection, so the migration proves they are in place rather than
-- assuming that writing them was enough. Every assertion here failed at least once while this file was being
-- written, which is the only reason to keep them.

DO $$
DECLARE
  v_count integer;
  v_claim_a uuid := gen_random_uuid();
BEGIN
  -- The cross-packaging foreign key exists and covers all three columns.
  SELECT count(*) INTO v_count
    FROM pg_constraint
   WHERE conname = 'packaging_environmental_claims_supersedes_same_packaging'
     AND contype = 'f'
     AND cardinality(conkey) = 3;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the supersede foreign key does not cover (tenant_id, supersedes_id, packaging_id)';
  END IF;

  -- The current-claims view excludes both superseded and withdrawn rows. Checked by reading the view
  -- definition for both exclusions: a view that forgot one would still return rows and look correct.
  SELECT count(*) INTO v_count
    FROM pg_views
   WHERE viewname = 'packaging_environmental_claims_current'
     AND position('supersedes_id' in definition) > 0
     AND position('packaging_environmental_claim_withdrawals' in definition) > 0;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the current-claims view does not exclude both superseded and withdrawn claims';
  END IF;

  -- Row level security is forced, not merely enabled. Enabled alone does not apply to the table owner, and
  -- the distinction has already produced a table in this schema that looked isolated and was not.
  SELECT count(*) INTO v_count
    FROM pg_class
   WHERE relname = 'packaging_environmental_claim_withdrawals'
     AND relrowsecurity
     AND relforcerowsecurity;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'row level security is not forced on packaging_environmental_claim_withdrawals';
  END IF;

  -- The application role can write a withdrawal and cannot change or remove one.
  IF NOT has_table_privilege('openppwr_app', 'packaging_environmental_claim_withdrawals', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot record a withdrawal';
  END IF;
  IF has_table_privilege('openppwr_app', 'packaging_environmental_claim_withdrawals', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'packaging_environmental_claim_withdrawals', 'DELETE') THEN
    RAISE EXCEPTION 'openppwr_app can alter or remove a withdrawal; the table is meant to be append-only';
  END IF;

  -- The claims table stays append-only too. This is asserted here rather than taken from migration 047,
  -- because adding a column is exactly the kind of change during which a grant gets widened by habit.
  IF has_table_privilege('openppwr_app', 'packaging_environmental_claims', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'packaging_environmental_claims', 'DELETE') THEN
    RAISE EXCEPTION 'openppwr_app can alter or remove an environmental claim; a correction must be a new row';
  END IF;

  PERFORM v_claim_a;
END
$$;

COMMIT;
