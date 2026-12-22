-- SPDX-License-Identifier: Apache-2.0
-- 063 — Article 17(2), last subparagraph: what a mandate must not contain, stated by a person
--
--   "The obligations laid down in Article 15(1) and the obligation to draw up the technical documentation referred to in
--    Annex VII and required under or pursuant to Articles 5 to 11 shall not form part of the authorised representative's
--    mandate."
--
-- `scope` (migration 045) holds the tasks in the words of the mandate, in any language. The assessment used to search
-- those words for the two reserved tasks. A search answers wrongly in both directions: "writes the documentation and
-- keeps it" was read as lawful, and "keeps the documentation drawn up by the manufacturer" as a finding. Whether a text
-- contains a task is a judgement, so the person who records the mandate states it and the assessment reads the statement.
--
--   true   neither reserved task forms part of the mandate
--   false  at least one of them does
--   NULL   nobody has stated it; never read as either answer
--
-- Expand-only: one nullable column without a default. Mandates already recorded read as "not stated".

BEGIN;

ALTER TABLE authorised_representative_mandates ADD COLUMN excludes_reserved_tasks boolean;

COMMENT ON COLUMN authorised_representative_mandates.excludes_reserved_tasks IS 'Article 17(2), last subparagraph: the operator''s statement that neither the obligations of Article 15(1) nor the drawing up of the Annex VII technical documentation form part of the mandate. false: at least one does. NULL: not stated.';

DO $assert$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE a.attrelid = 'authorised_representative_mandates'::regclass AND a.attname = 'excludes_reserved_tasks') THEN
    RAISE EXCEPTION 'migration 063: excludes_reserved_tasks must have no default, an omitted statement is not an answer';
  END IF;
  IF NOT has_column_privilege('openppwr_app', 'authorised_representative_mandates', 'excludes_reserved_tasks', 'INSERT') THEN
    RAISE EXCEPTION 'migration 063: openppwr_app cannot write excludes_reserved_tasks';
  END IF;
  IF has_column_privilege('openppwr_app', 'authorised_representative_mandates', 'excludes_reserved_tasks', 'UPDATE') THEN
    RAISE EXCEPTION 'migration 063: openppwr_app must not be able to rewrite excludes_reserved_tasks';
  END IF;
END
$assert$;

COMMIT;
