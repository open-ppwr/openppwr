-- Article 14, first paragraph, point (a): which regulated property an environmental claim is about.
--
-- The free text `characteristic` cannot be compared with anything. This column names the property from a closed list so that the
-- assessment can compare the claim with the minimum requirement where the text gives one. It is nullable: a claim that does not say
-- is not judged by silence, it reads as unknown. A recorded claim is never rewritten (append-only), so existing rows stay NULL.

ALTER TABLE packaging_environmental_claims ADD COLUMN regulated_property text
  CONSTRAINT packaging_environmental_claims_regulated_property_known CHECK (regulated_property IS NULL OR regulated_property IN (
    'heavy_metals', 'pfas', 'recycled_content', 'industrial_compostability', 'home_compostability',
    'recyclability', 'reusability', 'minimisation', 'empty_space', 'substances_of_concern', 'other'));

COMMENT ON COLUMN packaging_environmental_claims.regulated_property IS
  'Article 14(a): the regulated property the claim is about, from a closed list; NULL when the operator has not stated it.';

-- A view created with c.* keeps the columns it had: it is redefined so that every reader of the current claims sees the new one.
CREATE OR REPLACE VIEW packaging_environmental_claims_current WITH (security_invoker = true) AS
  SELECT c.*
    FROM packaging_environmental_claims c
   WHERE NOT EXISTS (
           SELECT 1 FROM packaging_environmental_claims s
            WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id)
     AND NOT EXISTS (
           SELECT 1 FROM packaging_environmental_claim_withdrawals w
            WHERE w.tenant_id = c.tenant_id AND w.claim_id = c.id);

REVOKE ALL ON packaging_environmental_claims_current FROM PUBLIC;
GRANT SELECT ON packaging_environmental_claims_current TO openppwr_app;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'packaging_environmental_claims_current' AND column_name = 'regulated_property') THEN
    RAISE EXCEPTION 'the current-claims view does not expose regulated_property';
  END IF;
END
$$;
