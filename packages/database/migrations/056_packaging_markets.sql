-- SPDX-License-Identifier: Apache-2.0
-- 056 — packaging markets: the Member States in which one packaging is made available
--
-- Until this migration a packaging carried one country, `packaging.country`. Regulation (EU) 2025/40 attaches
-- obligations to the Member State, not to the packaging, and several of them multiply with the number of States
-- a packaging reaches. Text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 44(2)   "Producers shall be obliged to register in the register referred to in paragraph 1 of this
--                   Article in each Member State where they make packaging or packaged products available on the
--                   territory of the Member State for the first time or where they unpack packaged products without
--                   being end users [...]"
--   Article 44(4)   "Producers shall not make available packaging or packaged products on the territory of a Member
--                   State for the first time, or unpack packaged products without being end users, if they or, where
--                   applicable, in accordance with Article 45, their authorised representatives for the extended
--                   producer responsibility are not registered in that Member State."
--   Article 15(8)   "[...] Manufacturers shall immediately inform the market surveillance authority of the Member
--                   State in which they made the packaging available of the suspected non-compliance and of the
--                   corrective measures taken."
--   Article 18(6)   "[...] Importers shall immediately inform the market surveillance authorities of the Member
--                   States in which they made the packaging available of the suspected non-compliance and of the
--                   corrective measures taken."
--   Article 19(5)   "[...] Distributors shall immediately inform the market surveillance authorities of the Member
--                   States in which they made the packaging available of the suspected non-conformity and of the
--                   corrective measures taken."
--   Article 25(2)   "By way of derogation from Article 4(2), Member States may maintain restrictions adopted before
--                   1 January 2025 on the placing on the market of packaging in the formats and for the uses listed
--                   in Annex V but made from materials not listed in Annex V."
--   Article 25(4)   "[...] Member States may allow micro-enterprises [...] to place on the market packaging in the
--                   formats and for the uses listed in point 3 of Annex V [...] where it has been demonstrated that
--                   it is not technically feasible not to use such packaging or to obtain access to infrastructure
--                   that is necessary for the functioning of a re-use system."
--   Annex V, point 2 "[...] Member States may set up exemptions in respect of this restriction if there is a
--                   demonstrated need to avoid water loss, or turgidity loss, microbiological hazards or physical
--                   shocks, oxidation, or if there is no other possibility to avoid commingling of organic fruits and
--                   vegetables with non-organic fruits and vegetables [...]"
--
-- What follows from the text, and what does not:
--
--   * The registration duty of Article 44(2) and the ban of 44(4) arise in EACH Member State where the packaging is
--     made available for the first time. "For the first time" is therefore a fact per State, and it is carried per
--     row here (`first_made_available_on`). The text does not distinguish a "first" State from later ones, so
--     `market_role` is not an Article item; it records which row the operator regards as the first market of the
--     packaging overall, and it is NULL when nobody said so.
--   * Articles 15(8), 18(6) and 19(5) name the authority of each State in which the packaging was made available,
--     for the manufacturer, the importer and the distributor respectively. The set of States a notification must
--     reach is the set of rows here with a market, which is what
--     `corrective_measure_notifications.authority_member_state` (migration 052) cannot know on its own.
--     Article 19(5) carries the duty in its second subparagraph, after the duty to see that corrective measures
--     are taken; reading only the first subparagraph makes the distributor look free of it, and this comment said
--     so until it was checked against the text.
--   * Articles 25(2) and 25(4) and Annex V point 2 leave derogations to each Member State. Whether a rule applies
--     to a packaging is therefore a function of the set of States it is in; the assessment engine (packages/
--     assessment) reads that set from `input.markets` as of this release.
--
-- What it adds: one table, two views, nothing else. No existing column, constraint, table or function changes.
--
-- Backward compatibility is the condition this was written under. `packaging.country` stays and keeps its
-- meaning: the main market. The migration copies it into one `packaging_markets` row per packaging, so a
-- deployment with one market behaves exactly as it did, and the migration proves the copy by counting.
--
-- What it refuses to do, and why
--
--   * It invents nothing for the copied rows. The date a packaging was first made available in its main market is
--     not known to the system, and `packaging.country` does not say whether that market was the first one. Those
--     rows therefore have NULL `market_role`, NULL `first_made_available_on` and NULL `recorded_by`, and carry
--     `origin = 'backfilled_from_packaging_country'` so that nobody mistakes them for something an operator
--     stated. A CHECK enforces that a backfilled row holds no stated fact beyond the country.
--   * It does not restrict `country_code` to a list of Member States. The shape is checked (two capital letters);
--     membership of the EU belongs to a legal status that changes, not to this schema. Rules say which countries
--     they cover, as `applicability.countries` already does.
--   * It does not rewrite the main market when a market is withdrawn. `packaging.country` is untouched by this
--     table in both directions.
--   * It gives the runtime principal no UPDATE and no DELETE. A market entered by mistake, or withdrawn, is a new
--     row naming the row it replaces (`supersedes_id`), as in migrations 050 and 052, because a record of where a
--     packaging was on the market is worth something to an authority only if it cannot be quietly rewritten.
--   * It does not decide anything per market. The assessment still yields ONE result per packaging and rule: a
--     packaging in two States whose thresholds differ gets a single verdict. That is the open decision recorded
--     as risk R-P2-01; per-market assessment would change the cardinality of `assessments` and `gaps` and is
--     not part of this migration.
--
-- "One active row per packaging and country" is declarative, with no trigger. A correction names the row it
-- replaces, the "replace only once" index lets a row be replaced once, and a partial unique index allows exactly
-- one ORIGINAL row (no `supersedes_id`) per packaging and country. Every other row replaces exactly one row of
-- the same packaging and country (the composite foreign key), and no row is replaced twice, so the number of rows
-- that have not been replaced equals the number of originals: one. The row that has not been replaced is the
-- current state of the market; it is "active" when `withdrawn_on` is NULL. Re-entering a market after a
-- withdrawal is a new row replacing the withdrawn one.
--
-- The foreign key into `packaging` cascades on delete, for the reason stated in migration 045 and asserted by
-- migration 052: the runtime principal cannot delete packaging, only the demonstration reset can, and without the
-- cascade a demonstration tenant that holds a market row could never be reset. The cascade removes only rows
-- describing the deleted packaging.
--
-- Rollback of the image needs no schema action. To remove the objects: drop the two views, then the table.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 0. Preconditions for copying `packaging.country`, checked before anything is created.
-- ---------------------------------------------------------------------------------------------------------

DO $guard$
DECLARE
  v_exempt boolean;
  v_count bigint;
  v_examples text;
BEGIN
  -- Both tables carry FORCE ROW LEVEL SECURITY. Under a role that is neither superuser nor BYPASSRLS this
  -- migration would read zero packaging rows and copy nothing, and the count assertion at the end would pass
  -- on two zeros. Migration 017 documents the same dependency; this states it where it matters.
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 056 copies packaging.country into packaging_markets and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS, so row-level security would hide them', current_user;
  END IF;

  -- `packaging.country` was validated by the import path only (`^[A-Z]{2}$`), never by the database. A row that
  -- reached the table another way would make the new CHECK refuse the copy; correcting it would be inventing a
  -- country, so the migration stops and names the rows.
  SELECT count(*), (array_agg(tenant_id::text || '/' || id ORDER BY tenant_id, id))[1:20]::text
    INTO v_count, v_examples
    FROM packaging WHERE country IS NULL OR country !~ '^[A-Z]{2}$';
  IF v_count > 0 THEN
    RAISE EXCEPTION 'migration 056 cannot copy packaging.country: % packaging row(s) hold a value that is not two capital letters (first 20 as tenant/id: %). Correct them, then run the migration again.', v_count, v_examples;
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The table.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_markets (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  -- NULL = not stated. Never defaulted: a default would answer "which market was first" for the operator.
  market_role text CHECK (market_role IS NULL OR market_role IN ('first_market', 'subsequent_market')),
  first_made_available_on date CHECK (first_made_available_on IS NULL OR first_made_available_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  -- NULL while the packaging is on the market in this State, and also when nobody recorded a withdrawal.
  withdrawn_on date CHECK (withdrawn_on IS NULL OR withdrawn_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  origin text NOT NULL DEFAULT 'recorded' CHECK (origin IN ('recorded', 'backfilled_from_packaging_country')),
  supersedes_id uuid,
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The market a correction replaces must be the same packaging in the same country, so a correction cannot be
  -- pointed at another market's record. The identity is the target of that foreign key.
  CONSTRAINT packaging_markets_identity UNIQUE (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_markets_supersedes_same_market
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code) REFERENCES packaging_markets (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_markets_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id),
  -- A packaging cannot have left a market before it entered it.
  CONSTRAINT packaging_markets_withdrawn_after_first CHECK (withdrawn_on IS NULL OR first_made_available_on IS NULL OR withdrawn_on >= first_made_available_on),
  -- An operator's record names who made it; only the copy made by this migration has no author.
  CONSTRAINT packaging_markets_recorded_by_unless_backfilled CHECK (origin <> 'recorded' OR recorded_by IS NOT NULL),
  -- The copy holds the country and nothing else: no role, no date, no author, no predecessor.
  CONSTRAINT packaging_markets_backfill_states_nothing_more CHECK (
    origin <> 'backfilled_from_packaging_country'
    OR (market_role IS NULL AND first_made_available_on IS NULL AND withdrawn_on IS NULL AND supersedes_id IS NULL AND recorded_by IS NULL))
);

-- One original per packaging and country. Together with the "replace only once" index and the supersede key
-- this leaves exactly one row per packaging and country that has not been replaced (see the header).
CREATE UNIQUE INDEX packaging_markets_one_original_per_market ON packaging_markets (tenant_id, packaging_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_markets_supersedes_once ON packaging_markets (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_markets_by_packaging ON packaging_markets (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_markets IS 'The Member States (countries) in which one packaging is made available. Articles 44(2) and 44(4) bind registration to each Member State where the packaging is made available for the first time; Articles 15(8), 18(6) and 19(5) direct the notification to the authority of each Member State in which it was made available; Articles 25(2) and 25(4) and Annex V point 2 leave derogations to each Member State. Append-only; a correction is a new row naming the row it replaces. packaging.country remains the main market.';
COMMENT ON COLUMN packaging_markets.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_markets.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_markets.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_markets.packaging_id IS 'Article 44(2): "packaging [...] available on the territory of the Member State" - the packaging made available in the country of this row.';
COMMENT ON COLUMN packaging_markets.country_code IS 'Articles 44(2), 15(8), 18(6), 19(5), 25(2), 25(4) and Annex V point 2: the Member State in which the packaging is made available (ISO 3166-1 alpha-2, shape checked only). The State whose register, market surveillance authority or derogation applies.';
COMMENT ON COLUMN packaging_markets.market_role IS 'Not an Article item. first_market = the operator regards this as the first market of the packaging overall; subsequent_market = a later one. Article 44(2) itself is per Member State ("in each Member State where they make packaging [...] available [...] for the first time"), so every row has its own first_made_available_on whatever its role. NULL = not stated; copied rows are NULL because packaging.country says which market is the main one, not which was first.';
COMMENT ON COLUMN packaging_markets.first_made_available_on IS 'Article 44(2) and 44(4): the date the packaging was made available in this Member State for the first time, which is when registration there is due and before which it must be held. NULL = not stated; it is never read as "before registration" nor as "after".';
COMMENT ON COLUMN packaging_markets.withdrawn_on IS 'Not an Article item. The date the packaging stopped being made available in this Member State. NULL = on the market, or no withdrawal was recorded. Entered on a replacing row, never by overwriting.';
COMMENT ON COLUMN packaging_markets.origin IS 'Not an Article item. recorded = stated by an operator through the API; backfilled_from_packaging_country = copied from packaging.country by migration 056, with no other fact stated.';
COMMENT ON COLUMN packaging_markets.supersedes_id IS 'Not an Article item. The row this one replaces, which must be the same packaging in the same country. NULL for an original record; at most one original exists per packaging and country.';
COMMENT ON COLUMN packaging_markets.recorded_by IS 'Not an Article item. Identity that recorded the market. NULL only on rows copied by migration 056, which have no author.';
COMMENT ON COLUMN packaging_markets.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Row-level security and grants: the same four statements as every append-only table since 045.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_markets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_markets
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_markets FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_markets TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Backfill: one row per existing packaging, from `packaging.country`, stating nothing else.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
SELECT p.tenant_id, gen_random_uuid(), p.id, p.country, NULL, NULL, NULL, 'backfilled_from_packaging_country', NULL, NULL
  FROM packaging p;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Reading what still stands: one definition for every reader, as in migrations 050 and 052.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW packaging_markets_current WITH (security_invoker = true) AS
  SELECT m.* FROM packaging_markets m
   WHERE NOT EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id);

-- The markets a packaging is on now: the state that stands and has not been withdrawn. This is the set the
-- assessment input `markets` is built from.
CREATE VIEW packaging_markets_active WITH (security_invoker = true) AS
  SELECT c.* FROM packaging_markets_current c WHERE c.withdrawn_on IS NULL;

COMMENT ON VIEW packaging_markets_current IS 'Market records not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_markets_active IS 'Current market records with no withdrawal: the countries a packaging is made available in. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON packaging_markets_current, packaging_markets_active FROM PUBLIC;
GRANT SELECT ON packaging_markets_current, packaging_markets_active TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Assertions: the migration proves the protection and the copy are in place instead of assuming that
--    writing them was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_flags record;
  v_problem text;
  v_count bigint;
  v_packaging bigint;
  v_name text;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'packaging_markets'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on packaging_markets';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'packaging_markets' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'no tenant_isolation policy on packaging_markets';
  END IF;
  IF NOT has_table_privilege('openppwr_app', 'packaging_markets', 'SELECT') OR NOT has_table_privilege('openppwr_app', 'packaging_markets', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot read and insert packaging_markets';
  END IF;
  IF has_table_privilege('openppwr_app', 'packaging_markets', 'UPDATE') OR has_table_privilege('openppwr_app', 'packaging_markets', 'DELETE')
     OR has_table_privilege('openppwr_app', 'packaging_markets', 'TRUNCATE') OR has_any_column_privilege('openppwr_app', 'packaging_markets', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app must not update, delete or truncate packaging_markets: the records are append-only';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
              WHERE c.oid = 'packaging_markets'::regclass AND a.grantee = 0) THEN
    RAISE EXCEPTION 'packaging_markets is granted to PUBLIC';
  END IF;
  IF has_table_privilege('openppwr_worker', 'packaging_markets', 'SELECT') OR has_table_privilege('openppwr_auth', 'packaging_markets', 'SELECT')
     OR has_table_privilege('openppwr_maintenance', 'packaging_markets', 'SELECT') OR has_table_privilege('openppwr_rotation', 'packaging_markets', 'SELECT') THEN
    RAISE EXCEPTION 'a principal other than the request-serving one can read packaging_markets';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.conrelid = 'packaging_markets'::regclass AND c.contype = 'p' AND a.attname = 'tenant_id') THEN
    RAISE EXCEPTION 'tenant_id is not part of the primary key of packaging_markets';
  END IF;

  -- "One active row per packaging and country": both unique partial indexes exist, and the supersede key covers
  -- tenant, parent identifier, packaging and country, so a correction cannot cross markets.
  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'packaging_markets_one_original_per_market'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%'
     AND indexdef LIKE '%tenant_id, packaging_id, country_code%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "one original per packaging and country" index is missing or is not unique and partial';
  END IF;
  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'packaging_markets_supersedes_once'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "replace only once" unique index is missing or is not unique and partial';
  END IF;
  SELECT count(*) INTO v_count FROM pg_constraint
   WHERE conname = 'packaging_markets_supersedes_same_market' AND contype = 'f' AND cardinality(conkey) = 4;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the supersede foreign key does not cover (tenant_id, supersedes_id, packaging_id, country_code)';
  END IF;

  -- The reference into packaging cascades, otherwise the demonstration reset fails with a key violation.
  SELECT count(*) INTO v_count FROM pg_constraint c JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.conrelid = 'packaging_markets'::regclass AND c.contype = 'f' AND ref.relname = 'packaging' AND c.confdeltype = 'c';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'packaging_markets does not reference packaging with ON DELETE CASCADE';
  END IF;

  FOREACH v_name IN ARRAY ARRAY['packaging_markets_current', 'packaging_markets_active']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- Every column says which paragraph it comes from, or that it is not an Article item.
  SELECT string_agg(a.attname, ', ') INTO v_problem
    FROM pg_attribute a
   WHERE a.attrelid = 'packaging_markets'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+\([0-9]+\)|Annex V|Not an Article item)';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'columns of packaging_markets without a reference to the provision they come from: %', v_problem;
  END IF;

  -- Backward compatibility, measured. Every packaging has exactly one copied row, in its own country, and the
  -- copy states nothing more. Counted from both sides so that neither a missing row nor an extra one passes.
  SELECT count(*) INTO v_packaging FROM packaging;
  SELECT count(*) INTO v_count FROM packaging_markets WHERE origin = 'backfilled_from_packaging_country';
  IF v_count <> v_packaging THEN
    RAISE EXCEPTION 'main-market copy is incomplete: % packaging row(s) but % copied market row(s)', v_packaging, v_count;
  END IF;
  SELECT count(*) INTO v_count FROM packaging p
   WHERE NOT EXISTS (SELECT 1 FROM packaging_markets m
                      WHERE m.tenant_id = p.tenant_id AND m.packaging_id = p.id AND m.country_code = p.country
                        AND m.origin = 'backfilled_from_packaging_country');
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% packaging row(s) have no copied market row in their own country', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM (
    SELECT tenant_id, packaging_id FROM packaging_markets WHERE origin = 'backfilled_from_packaging_country' GROUP BY 1, 2 HAVING count(*) > 1) d;
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% packaging row(s) have more than one copied market row', v_count;
  END IF;
END
$assert$;

COMMIT;
