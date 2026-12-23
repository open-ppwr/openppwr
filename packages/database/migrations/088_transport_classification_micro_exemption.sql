-- Article 29(13): the exemption of micro-enterprises that made little packaging available.
--
--   "Economic operators shall be exempt from the obligation to meet the targets set out in this Article for a calendar year,
--    if during that calendar year they: (a) made not more than 1 000 kg of packaging available on the territory of a Member
--    State; and (b) fall within the definition of micro-enterprise as set out in Recommendation 2003/361/EC as applicable
--    on 11 February 2025."
--
-- The paragraph speaks of "the targets set out in this Article", and the Article is headed "Re-use targets"; Article 29(17)
-- calls what Article 29 lays down "Targets". The paragraphs 29(2) and 29(3) are in that Article, so the exemption is read
-- as reaching them (a point put to a lawyer, docs/regulatory/K1_RULE_PACK.md). The two conditions are two statements of
-- the operator that uses the packaging, valid for the calendar year in which they are stated.
--
-- Both columns are appended to the register of migration 073; NULL = not stated, which keeps the exemption open (the rule is
-- then UNKNOWN), never "not exempt" and never "exempt".

ALTER TABLE transport_packaging_classifications
  ADD COLUMN micro_enterprise boolean,
  ADD COLUMN at_most_one_thousand_kg boolean;

COMMENT ON COLUMN transport_packaging_classifications.micro_enterprise IS 'Article 29(13), point (b): whether the operator that uses the packaging "fall[s] within the definition of micro-enterprise as set out in Recommendation 2003/361/EC as applicable on 11 February 2025", in the calendar year of stated_on. NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.at_most_one_thousand_kg IS 'Article 29(13), point (a): whether the operator "made not more than 1 000 kg of packaging available on the territory of a Member State" in the calendar year of stated_on. NULL = not stated.';

-- The view was created with `r.*` and keeps the columns it knew; the new columns are appended at the end of the table, so the
-- same definition replaces it without disturbing the grants.
CREATE OR REPLACE VIEW transport_packaging_classifications_current WITH (security_invoker = true) AS
  SELECT r.* FROM transport_packaging_classifications r
   WHERE NOT EXISTS (SELECT 1 FROM transport_packaging_classifications s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);
