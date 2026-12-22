-- SPDX-License-Identifier: Apache-2.0
-- 061 — Article 25 and Annex V: the class of a packaging format, the features that decide it, and the derogations a
-- Member State sets for it
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 25(1)  "From 1 January 2030, economic operators shall not place on the market packaging in the formats and
--                  for the uses listed in Annex V."
--   Article 25(2)  "By way of derogation from Article 4(2), Member States may maintain restrictions adopted before
--                  1 January 2025 on the placing on the market of packaging in the formats and for the uses listed in
--                  Annex V but made from materials not listed in Annex V."
--   Article 25(3)  "Paragraph 1 of this Article shall be without prejudice to Article 9(2), point (b)."
--   Article 25(4)  "By way of derogation from paragraph 1 of this Article, Member States may allow micro-enterprises as
--                  defined in Recommendation 2003/361/EC as applicable on 11 February 2025 to place on the market
--                  packaging in the formats and for the uses listed in point 3 of Annex V to this Regulation where it
--                  has been demonstrated that it is not technically feasible not to use such packaging or to obtain
--                  access to infrastructure that is necessary for the functioning of a re-use system."
--   Article 25(5)  and (6): Commission review by 12 February 2032 and guidelines by 12 February 2027 (not operator data).
--   Annex V        six rows, each a packaging format, its restricted use and an illustrative example:
--                  1. single-use plastic grouped packaging - "Single-use plastic packaging used at the point of sale to
--                     group goods sold in bottles, cans, tins, pots, tubs, and packets designed as convenience
--                     packaging to enable or encourage consumers to purchase more than one product. This excludes
--                     grouped packaging necessary to facilitate handling.";
--                  2. single-use plastic packaging for unprocessed fresh fruit and vegetables - "for less than 1,5 kg
--                     pre-packed fresh fruit and vegetables. Member States may set up exemptions in respect of this
--                     restriction if there is a demonstrated need to avoid water loss, or turgidity loss,
--                     microbiological hazards or physical shocks, oxidation, or if there is no other possibility to
--                     avoid commingling of organic fruits and vegetables with non-organic fruits and vegetables [...]";
--                  3. single-use plastic packaging for foods and beverages "filled and consumed within the premises in
--                     the HORECA sector [...]. Establishments in the HORECA sector that do not have access to drinking
--                     water are exempted.";
--                  4. single-use plastic packaging for condiments, preserves, sauces, coffee creamer, sugar and
--                     seasoning in the HORECA sector - "containing individual portions or servings [...] except [...]
--                     (a) such packaging is provided together with take-away ready-prepared food intended for
--                     immediate consumption without the need of any further preparation; (b) such packaging is
--                     required to ensure safety and hygiene in establishments where there is a medical requirement
--                     for individualised care, such as hospitals, clinics or nursing homes.";
--                  5. single-use accommodation sector packaging intended for an individual booking - "Single-use
--                     packaging for cosmetics, hygiene and toiletry products for the use in the accommodation sector
--                     [...] intended for an individual booking only and intended to be discarded before the next guest
--                     arrives.";
--                  6. very lightweight plastic carrier bags - "except for very lightweight plastic carrier bags
--                     required for hygiene reasons or provided as sales packaging for loose food when this helps to
--                     prevent food wastage."
--   Article 3      'very lightweight plastic carrier bags' means "plastic carrier bags with a wall thickness below 15
--                  microns"; 'HORECA sector' means "Accommodation and Food Service Activities according to NACE Rev. 2".
--
-- What the text fixes and what it leaves open:
--
--   * The six rows of Annex V are the whole list. `format_class` is closed to those six words plus one more,
--     `not_listed_in_annex_v`, which is an operator's statement that no row applies; it is not NULL, which says nothing.
--   * Each row has features that decide it, and they are different per row: a mass limit (row 2), a premises test and a
--     drinking-water test (row 3), three exceptions (row 4), a booking test (row 5), a thickness and two exceptions
--     (row 6). The register stores each feature as the operator's statement (nullable boolean, or the raw number for
--     mass and thickness), and a CHECK keeps a feature on the class it belongs to, so a row 3 packaging cannot carry a
--     row 6 exception. The database applies none of the limits: 1,5 kg and 15 microns are in the text, but comparing
--     with them is a rule's job and the rule reads the raw number.
--   * Whether a packaging is "single-use" and "plastic" is not stored again here. Rows 1 to 4 and 6 are about
--     single-use plastic, row 5 about single-use packaging of any material; those two facts already exist on the
--     packaging (migrations 042 and 043: `packaging.reusable`, `materials.is_plastic`) and a second copy could disagree
--     with the first.
--   * Article 25(2) is a Member State's power to MAINTAIN a restriction adopted before 1 January 2025 for packaging in
--     an Annex V format "but made from materials not listed in Annex V". It restricts; it does not allow. Article 25(4)
--     and the Annex V point 2 exemptions are the opposite: they allow what Article 25(1) forbids. The three
--     derogation kinds therefore carry a generated `derogation_effect` so the direction is data, not a convention.
--   * All three derogations are Member State powers, so they are stated per packaging and per Member State, hanging from
--     the packaging's market (migration 056). A packaging in two States can be restricted in one and allowed in the
--     other; the register holds both, and the assessment decides per State.
--   * Article 25(4) has two conditions: that the operator is a micro-enterprise (the statement is in
--     `operator_micro_enterprise_statements`, migration 057, and is joined by the rule, not duplicated here) and that
--     "it has been demonstrated that it is not technically feasible not to use such packaging or to obtain access to
--     infrastructure that is necessary for the functioning of a re-use system". The second condition is read as two
--     limbs and stored as two nullable booleans, because the text joins them with "or" and an operator can rely on
--     either. Who demonstrates and to whom is not stated in the text; nothing here decides it. The allowance is
--     limited to point 3 of Annex V and a CHECK holds it there.
--   * The Annex V point 2 exemption needs "a demonstrated need" for one of five named reasons or the commingling
--     case. The six reasons are closed to the text's own words. Which fruits and vegetables are excluded from point 2
--     is for the Commission guidelines of Article 25(6), due 12 February 2027 and not published when this was written;
--     nothing about fruit and vegetable species is stored.
--   * Article 25(3) preserves Article 9(2), point (b) (certain compostable packaging). The register does not model it;
--     the rule that applies Article 25 must read Article 9 separately.
--
-- Missing data is NULL and never a default. A packaging with no classification row has not been classified, which is
-- not the same as `not_listed_in_annex_v`.
--
-- The one hard date in the text that is stored as a check: a restriction maintained under Article 25(2) was "adopted
-- before 1 January 2025", so an instrument adopted on or after that date is refused as an Article 25(2) record.
--
-- Shape: the same as migrations 050, 054 and 056. Both tables are append-only. A correction is a new row naming the row
-- it replaces; `openppwr_app` holds SELECT and INSERT and nothing else. A classification can be corrected to another
-- class (classifying wrongly is the likeliest error) but not to another packaging. A derogation correction keeps the
-- packaging, the market's country and the kind. A packaging may fall under more than one Annex V row (for example row 3
-- and row 4 for a single-use plastic portion cup in a restaurant), so several current classification rows per packaging
-- are legitimate; the derogation register allows one current row per packaging, State, kind, row and reason.
--
-- Foreign keys into `packaging` and `packaging_markets` cascade on delete (migration 045): only the demonstration reset
-- deletes packaging, and without the cascade a demonstration tenant that holds one of these rows could never be reset.
--
-- Rollback of the image needs no schema action. To remove the objects: drop the two views, then the two tables.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The class of a packaging format and the features that decide it (Annex V).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_format_classifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  format_class text NOT NULL CHECK (format_class IN (
    'annex_v_1_single_use_plastic_grouped',
    'annex_v_2_fresh_fruit_vegetables_unprocessed',
    'annex_v_3_horeca_filled_and_consumed_on_premises',
    'annex_v_4_horeca_individual_portions',
    'annex_v_5_accommodation_individual_booking',
    'annex_v_6_very_lightweight_carrier_bag',
    'not_listed_in_annex_v')),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  -- Row 1.
  grouped_for_convenience_purchase boolean,
  grouped_necessary_for_handling boolean,
  -- Row 2. The raw mass; the 1,5 kg of the text is applied by a rule.
  unprocessed_fresh_fruit_vegetables boolean,
  prepacked_content_mass_g numeric(14,3) CHECK (prepacked_content_mass_g IS NULL OR prepacked_content_mass_g > 0),
  -- Row 3.
  filled_and_consumed_on_premises boolean,
  horeca_establishment_has_drinking_water boolean,
  -- Row 4.
  individual_portion_condiment boolean,
  provided_with_takeaway_ready_food boolean,
  medical_individualised_care_setting boolean,
  -- Row 5.
  accommodation_individual_booking_only boolean,
  -- Row 6. The raw thickness; the 15 microns of Article 3 are applied by a rule.
  wall_thickness_microns numeric(8,3) CHECK (wall_thickness_microns IS NULL OR wall_thickness_microns > 0),
  required_for_hygiene boolean,
  loose_food_wastage_prevention boolean,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- A feature stays on the Annex V row it belongs to.
  CONSTRAINT packaging_format_classifications_row_1_features CHECK (
    format_class = 'annex_v_1_single_use_plastic_grouped'
    OR (grouped_for_convenience_purchase IS NULL AND grouped_necessary_for_handling IS NULL)),
  CONSTRAINT packaging_format_classifications_row_2_features CHECK (
    format_class = 'annex_v_2_fresh_fruit_vegetables_unprocessed'
    OR (unprocessed_fresh_fruit_vegetables IS NULL AND prepacked_content_mass_g IS NULL)),
  CONSTRAINT packaging_format_classifications_row_3_features CHECK (
    format_class = 'annex_v_3_horeca_filled_and_consumed_on_premises'
    OR (filled_and_consumed_on_premises IS NULL AND horeca_establishment_has_drinking_water IS NULL)),
  CONSTRAINT packaging_format_classifications_row_4_features CHECK (
    format_class = 'annex_v_4_horeca_individual_portions'
    OR (individual_portion_condiment IS NULL AND provided_with_takeaway_ready_food IS NULL AND medical_individualised_care_setting IS NULL)),
  CONSTRAINT packaging_format_classifications_row_5_features CHECK (
    format_class = 'annex_v_5_accommodation_individual_booking' OR accommodation_individual_booking_only IS NULL),
  CONSTRAINT packaging_format_classifications_row_6_features CHECK (
    format_class = 'annex_v_6_very_lightweight_carrier_bag'
    OR (wall_thickness_microns IS NULL AND required_for_hygiene IS NULL AND loose_food_wastage_prevention IS NULL)),
  CONSTRAINT packaging_format_classifications_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT packaging_format_classifications_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_format_classifications (tenant_id, id, packaging_id),
  CONSTRAINT packaging_format_classifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_format_classifications_supersedes_once ON packaging_format_classifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_format_classifications_by_packaging ON packaging_format_classifications (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_format_classifications IS 'Article 25(1) and Annex V: the row of Annex V a packaging format falls under (or that it falls under none), with the features that decide the row. A packaging may fall under more than one row. Append-only; a correction is a new row naming the row it replaces, and may change the class. No row means not classified, which is not "not listed in Annex V".';
COMMENT ON COLUMN packaging_format_classifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_format_classifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_format_classifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_format_classifications.packaging_id IS 'Article 25(1): the packaging whose format is classified.';
COMMENT ON COLUMN packaging_format_classifications.format_class IS 'Annex V, rows 1 to 6, named by the row number: annex_v_1_single_use_plastic_grouped, annex_v_2_fresh_fruit_vegetables_unprocessed, annex_v_3_horeca_filled_and_consumed_on_premises, annex_v_4_horeca_individual_portions, annex_v_5_accommodation_individual_booking, annex_v_6_very_lightweight_carrier_bag; not_listed_in_annex_v = the operator states that no row applies. The words after the number are reminders, not the text.';
COMMENT ON COLUMN packaging_format_classifications.stated_on IS 'Article 25(1) and Annex V: the date the operator stated the classification. The Article sets no date; the restriction applies from 1 January 2030.';
COMMENT ON COLUMN packaging_format_classifications.grouped_for_convenience_purchase IS 'Annex V row 1: whether the packaging is "used at the point of sale to group goods sold in bottles, cans, tins, pots, tubs, and packets designed as convenience packaging to enable or encourage consumers to purchase more than one product". Row 1 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.grouped_necessary_for_handling IS 'Annex V row 1: whether the grouped packaging is "necessary to facilitate handling", which the row excludes. Row 1 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.unprocessed_fresh_fruit_vegetables IS 'Annex V row 2: whether the packaging holds "unprocessed fresh fruit and vegetables" (the row''s title); the Commission guidelines of Article 25(6) will list the fruits and vegetables excluded from point 2. Row 2 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.prepacked_content_mass_g IS 'Annex V row 2: the mass of the pre-packed fresh fruit and vegetables in grams, which the row compares with "less than 1,5 kg". The raw number; the comparison is a rule''s. Row 2 only; NULL = not stated, never 0.';
COMMENT ON COLUMN packaging_format_classifications.filled_and_consumed_on_premises IS 'Annex V row 3: whether the packaging is for foods and beverages "filled and consumed within the premises in the HORECA sector", which "include all eating areas inside and outside a place of business". Row 3 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.horeca_establishment_has_drinking_water IS 'Annex V row 3: whether the establishment has access to drinking water; "Establishments in the HORECA sector that do not have access to drinking water are exempted". Row 3 only; NULL = not stated, which is not read as "has none".';
COMMENT ON COLUMN packaging_format_classifications.individual_portion_condiment IS 'Annex V row 4: whether the packaging contains "individual portions or servings" of "condiments, preserves, sauces, coffee creamer, sugar and seasoning" in the HORECA sector. Row 4 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.provided_with_takeaway_ready_food IS 'Annex V row 4, exception (a): whether the packaging "is provided together with take-away ready-prepared food intended for immediate consumption without the need of any further preparation". Row 4 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.medical_individualised_care_setting IS 'Annex V row 4, exception (b): whether the packaging "is required to ensure safety and hygiene in establishments where there is a medical requirement for individualised care, such as hospitals, clinics or nursing homes". Row 4 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.accommodation_individual_booking_only IS 'Annex V row 5: whether the single-use packaging for cosmetics, hygiene and toiletry products in the accommodation sector is "intended for an individual booking only and intended to be discarded before the next guest arrives". Row 5 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.wall_thickness_microns IS 'Annex V row 6 and Article 3: the wall thickness of the plastic carrier bag in microns; a very lightweight plastic carrier bag has a "wall thickness below 15 microns". The raw number; the comparison is a rule''s. Row 6 only; NULL = not stated, never 0.';
COMMENT ON COLUMN packaging_format_classifications.required_for_hygiene IS 'Annex V row 6, exception: whether the very lightweight bag is "required for hygiene reasons". Row 6 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.loose_food_wastage_prevention IS 'Annex V row 6, exception: whether the bag is "provided as sales packaging for loose food when this helps to prevent food wastage". Row 6 only; NULL = not stated.';
COMMENT ON COLUMN packaging_format_classifications.evidence_id IS 'Article 25(1): the stored file that documents the classification (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_format_classifications.supersedes_id IS 'Not an Article item. The classification this row corrects, which must concern the same packaging; the class may change. NULL for an original record.';
COMMENT ON COLUMN packaging_format_classifications.recorded_by IS 'Not an Article item. Identity that recorded the classification.';
COMMENT ON COLUMN packaging_format_classifications.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Derogations a Member State sets (Article 25(2), Article 25(4), Annex V point 2), per packaging and State.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_format_derogations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  market_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  derogation_kind text NOT NULL CHECK (derogation_kind IN (
    'art_25_2_maintained_restriction',
    'art_25_4_micro_enterprise_allowance',
    'annex_v_point_2_exemption')),
  -- The direction of the derogation, fixed by the text for each kind: 25(2) restricts, the other two allow.
  derogation_effect text GENERATED ALWAYS AS (
    CASE derogation_kind
      WHEN 'art_25_2_maintained_restriction' THEN 'national_restriction'
      ELSE 'placing_on_market_permitted'
    END
  ) STORED,
  annex_v_row smallint NOT NULL CHECK (annex_v_row BETWEEN 1 AND 6),
  member_state_instrument_reference text CHECK (member_state_instrument_reference IS NULL OR length(btrim(member_state_instrument_reference)) BETWEEN 1 AND 500),
  instrument_adopted_on date CHECK (instrument_adopted_on IS NULL OR instrument_adopted_on BETWEEN DATE '1900-01-01' AND DATE '2100-12-31'),
  in_force_from date CHECK (in_force_from IS NULL OR in_force_from BETWEEN DATE '1900-01-01' AND DATE '2100-12-31'),
  in_force_to date CHECK (in_force_to IS NULL OR in_force_to BETWEEN DATE '1900-01-01' AND DATE '2100-12-31'),
  -- Article 25(2): the materials the maintained restriction covers, "materials not listed in Annex V".
  restricted_material_description text CHECK (restricted_material_description IS NULL OR length(btrim(restricted_material_description)) BETWEEN 1 AND 500),
  -- Article 25(4): the micro-enterprise and the two limbs of the demonstration.
  micro_enterprise_operator_id uuid,
  technically_infeasible_to_avoid boolean,
  technically_infeasible_to_access_reuse_infrastructure boolean,
  -- Annex V point 2: the demonstrated need.
  exemption_reason text CHECK (exemption_reason IS NULL OR exemption_reason IN (
    'avoid_water_loss', 'avoid_turgidity_loss', 'avoid_microbiological_hazard', 'avoid_physical_shock', 'avoid_oxidation',
    'avoid_commingling_organic_with_non_organic')),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The derogation belongs to a market of this packaging, in the country it names. Any version of the market row
  -- identifies the same packaging and country (a correction cannot change them, migration 056).
  FOREIGN KEY (tenant_id, market_id, packaging_id, country_code) REFERENCES packaging_markets (tenant_id, id, packaging_id, country_code) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, micro_enterprise_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_format_derogations_period_ordered CHECK (in_force_to IS NULL OR in_force_from IS NULL OR in_force_to >= in_force_from),
  -- Article 25(4) is limited to "point 3 of Annex V"; Annex V point 2 concerns row 2.
  CONSTRAINT packaging_format_derogations_row_matches_kind CHECK (
    derogation_kind = 'art_25_2_maintained_restriction'
    OR (derogation_kind = 'art_25_4_micro_enterprise_allowance' AND annex_v_row = 3)
    OR (derogation_kind = 'annex_v_point_2_exemption' AND annex_v_row = 2)),
  -- "restrictions adopted before 1 January 2025": the one date the text itself fixes.
  CONSTRAINT packaging_format_derogations_25_2_adopted_before_2025 CHECK (
    derogation_kind <> 'art_25_2_maintained_restriction' OR instrument_adopted_on IS NULL OR instrument_adopted_on < DATE '2025-01-01'),
  -- Fields stay with the kind they belong to.
  CONSTRAINT packaging_format_derogations_kind_fields CHECK (
    (derogation_kind = 'art_25_2_maintained_restriction'
       OR (restricted_material_description IS NULL))
    AND (derogation_kind = 'art_25_4_micro_enterprise_allowance'
       OR (micro_enterprise_operator_id IS NULL AND technically_infeasible_to_avoid IS NULL AND technically_infeasible_to_access_reuse_infrastructure IS NULL))
    AND (derogation_kind = 'annex_v_point_2_exemption' OR exemption_reason IS NULL)),
  -- Article 25(2) restrictions were "adopted before 1 January 2025", the other two have no adoption date in the text.
  CONSTRAINT packaging_format_derogations_adoption_date_is_25_2_only CHECK (derogation_kind = 'art_25_2_maintained_restriction' OR instrument_adopted_on IS NULL),
  -- Article 25(4) names the micro-enterprise.
  CONSTRAINT packaging_format_derogations_25_4_names_operator CHECK (derogation_kind <> 'art_25_4_micro_enterprise_allowance' OR micro_enterprise_operator_id IS NOT NULL),
  -- Annex V point 2 names its reason.
  CONSTRAINT packaging_format_derogations_point_2_names_reason CHECK (derogation_kind <> 'annex_v_point_2_exemption' OR exemption_reason IS NOT NULL),
  CONSTRAINT packaging_format_derogations_identity UNIQUE (tenant_id, id, packaging_id, country_code, derogation_kind),
  -- A correction names a record of the same packaging, the same country and the same kind of derogation.
  CONSTRAINT packaging_format_derogations_supersedes_same_derogation
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code, derogation_kind)
    REFERENCES packaging_format_derogations (tenant_id, id, packaging_id, country_code, derogation_kind),
  CONSTRAINT packaging_format_derogations_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

-- One original per packaging, State, kind, Annex V row and reason. Together with the "replace only once" index and the
-- supersede key this leaves exactly one row not yet replaced for each.
CREATE UNIQUE INDEX packaging_format_derogations_one_original ON packaging_format_derogations
  (tenant_id, packaging_id, country_code, derogation_kind, annex_v_row, (coalesce(exemption_reason, ''))) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_format_derogations_supersedes_once ON packaging_format_derogations (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_format_derogations_by_packaging ON packaging_format_derogations (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_format_derogations IS 'Article 25(2), Article 25(4) and Annex V point 2: a derogation a Member State sets from the Annex V restriction, as it applies to one packaging in one of its markets (056). 25(2) maintains a restriction adopted before 1 January 2025 on packaging made from materials not listed in Annex V (it restricts); 25(4) lets micro-enterprises place on the market packaging of Annex V point 3 where the demonstration is made (it allows); Annex V point 2 lets States exempt fresh fruit and vegetable packaging for a demonstrated need (it allows). Append-only; a correction is a new row naming the row it replaces. No row means none recorded, which is not "none exists".';
COMMENT ON COLUMN packaging_format_derogations.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_format_derogations.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_format_derogations.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_format_derogations.packaging_id IS 'Article 25: the packaging the derogation applies to in the Member State of this row.';
COMMENT ON COLUMN packaging_format_derogations.market_id IS 'Article 25(2), 25(4) and Annex V point 2: the market (a row of packaging_markets, 056) of the Member State that "may" maintain, allow or exempt. Must be a market of this packaging in country_code.';
COMMENT ON COLUMN packaging_format_derogations.country_code IS 'Article 25(2), 25(4) and Annex V point 2: the Member State whose derogation this is (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN packaging_format_derogations.derogation_kind IS 'Article 25(2) = art_25_2_maintained_restriction ("Member States may maintain restrictions adopted before 1 January 2025"); Article 25(4) = art_25_4_micro_enterprise_allowance ("Member States may allow micro-enterprises [...] to place on the market"); Annex V point 2 = annex_v_point_2_exemption ("Member States may set up exemptions in respect of this restriction"). The three the text names, and no others.';
COMMENT ON COLUMN packaging_format_derogations.derogation_effect IS 'Article 25(2) and 25(4), Annex V point 2: national_restriction for 25(2) (the State keeps a restriction), placing_on_market_permitted for 25(4) and Annex V point 2 (the State allows what Article 25(1) forbids). Generated from the kind; it cannot be written.';
COMMENT ON COLUMN packaging_format_derogations.annex_v_row IS 'Annex V: the row (1 to 6) the derogation relates to. Fixed to row 3 for Article 25(4) ("point 3 of Annex V") and to row 2 for Annex V point 2; free among the six for Article 25(2) ("the formats and for the uses listed in Annex V").';
COMMENT ON COLUMN packaging_format_derogations.member_state_instrument_reference IS 'Article 25(2), 25(4) and Annex V point 2: the national act or decision by which the State maintains, allows or exempts. Free text. NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.instrument_adopted_on IS 'Article 25(2): the date the maintained restriction was adopted, which must be before 1 January 2025 ("restrictions adopted before 1 January 2025"). Only for Article 25(2); the other two kinds have no adoption date in the text. NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.in_force_from IS 'Article 25(2), 25(4) and Annex V point 2: the first day the national measure applies. The text sets none; NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.in_force_to IS 'Article 25(2), 25(4) and Annex V point 2: the last day the national measure applies. NULL = no end stated, which is not read as "still in force".';
COMMENT ON COLUMN packaging_format_derogations.restricted_material_description IS 'Article 25(2): the "materials not listed in Annex V" the maintained restriction covers, in the words of the instrument. Only for Article 25(2). NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.micro_enterprise_operator_id IS 'Article 25(4): the "micro-enterprise" allowed to place the packaging on the market. Required for Article 25(4), absent otherwise. Its status is the statement in operator_micro_enterprise_statements (057), joined by the rule.';
COMMENT ON COLUMN packaging_format_derogations.technically_infeasible_to_avoid IS 'Article 25(4): "it has been demonstrated that it is not technically feasible not to use such packaging" - first limb. Only for Article 25(4); NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.technically_infeasible_to_access_reuse_infrastructure IS 'Article 25(4): "it has been demonstrated that it is not technically feasible [...] to obtain access to infrastructure that is necessary for the functioning of a re-use system" - second limb. Only for Article 25(4); NULL = not stated.';
COMMENT ON COLUMN packaging_format_derogations.exemption_reason IS 'Annex V point 2: the "demonstrated need" the exemption rests on - avoid_water_loss, avoid_turgidity_loss, avoid_microbiological_hazard, avoid_physical_shock, avoid_oxidation, or avoid_commingling_organic_with_non_organic ("no other possibility to avoid commingling of organic fruits and vegetables with non-organic fruits and vegetables"). Required for Annex V point 2, absent otherwise.';
COMMENT ON COLUMN packaging_format_derogations.evidence_id IS 'Article 25(4) and Annex V point 2: the stored file that documents the demonstration or the national measure (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_format_derogations.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging, the same country and the same kind. NULL for an original; at most one original exists per packaging, country, kind, Annex V row and reason.';
COMMENT ON COLUMN packaging_format_derogations.recorded_by IS 'Not an Article item. Identity that recorded the derogation.';
COMMENT ON COLUMN packaging_format_derogations.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Row-level security and grants.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_format_classifications', 'packaging_format_derogations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Reading what still stands.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW packaging_format_classifications_current WITH (security_invoker = true) AS
  SELECT c.* FROM packaging_format_classifications c
   WHERE NOT EXISTS (SELECT 1 FROM packaging_format_classifications s WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id);

CREATE VIEW packaging_format_derogations_current WITH (security_invoker = true) AS
  SELECT d.* FROM packaging_format_derogations d
   WHERE NOT EXISTS (SELECT 1 FROM packaging_format_derogations s WHERE s.tenant_id = d.tenant_id AND s.supersedes_id = d.id);

COMMENT ON VIEW packaging_format_classifications_current IS 'Format classifications not replaced by a correction. A packaging can have several (one per Annex V row that applies). security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_format_derogations_current IS 'Member State derogations not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON packaging_format_classifications_current, packaging_format_derogations_current FROM PUBLIC;
GRANT SELECT ON packaging_format_classifications_current, packaging_format_derogations_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.format_classification_recorded', 'openppwr_app'),
  ('packaging.format_classification_corrected', 'openppwr_app'),
  ('packaging.format_derogation_recorded', 'openppwr_app'),
  ('packaging.format_derogation_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Assertions.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_tables text[] := ARRAY['packaging_format_classifications', 'packaging_format_derogations'];
  v_views text[] := ARRAY['packaging_format_classifications_current', 'packaging_format_derogations_current'];
  v_once text[] := ARRAY['packaging_format_classifications_supersedes_once', 'packaging_format_derogations_supersedes_once'];
  v_supersede_fks text[] := ARRAY['packaging_format_classifications_supersedes_same_packaging', 'packaging_format_derogations_supersedes_same_derogation'];
  v_supersede_widths integer[] := ARRAY[3, 5];
  v_name text;
  v_index integer;
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN
      RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'no tenant_isolation policy on %', v_table;
    END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table;
    END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE')
       OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update, delete or truncate %: the records are append-only', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
    IF has_table_privilege('openppwr_worker', v_table, 'SELECT') OR has_table_privilege('openppwr_auth', v_table, 'SELECT')
       OR has_table_privilege('openppwr_maintenance', v_table, 'SELECT') OR has_table_privilege('openppwr_rotation', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can read %', v_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.conrelid = v_table::regclass AND c.contype = 'p' AND a.attname = 'tenant_id') THEN
      RAISE EXCEPTION 'tenant_id is not part of the primary key of %', v_table;
    END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem
      FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'columns of % without a reference to the provision they come from: %', v_table, v_problem;
    END IF;
  END LOOP;

  FOR v_index IN 1 .. cardinality(v_once)
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_once[v_index]
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index % is missing or is not unique and partial', v_once[v_index];
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint
     WHERE conname = v_supersede_fks[v_index] AND contype = 'f' AND cardinality(conkey) = v_supersede_widths[v_index];
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % is missing or does not cover % columns', v_supersede_fks[v_index], v_supersede_widths[v_index];
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'packaging_format_derogations_one_original'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "one original per packaging, State, kind, row and reason" index is missing or is not unique and partial';
  END IF;

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- The direction column is generated, not writable.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'packaging_format_derogations'::regclass AND attname = 'derogation_effect'
                  AND attgenerated = 's' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'packaging_format_derogations.derogation_effect is not a stored generated column';
  END IF;

  -- The derogation hangs from a market of the same packaging and country.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'packaging_format_derogations'::regclass AND contype = 'f'
                  AND confrelid = 'packaging_markets'::regclass AND cardinality(conkey) = 4 AND confdeltype = 'c') THEN
    RAISE EXCEPTION 'packaging_format_derogations does not reference packaging_markets on (tenant_id, market_id, packaging_id, country_code) with cascade';
  END IF;

  -- Six rows of Annex V plus the explicit "none", no more.
  IF (SELECT count(*) FROM regexp_matches(pg_get_constraintdef((SELECT oid FROM pg_constraint
        WHERE conrelid = 'packaging_format_classifications'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%annex_v_1_single_use_plastic_grouped%'
          AND pg_get_constraintdef(oid) LIKE '%not_listed_in_annex_v%')), 'annex_v_[1-6]_', 'g')) <> 6 THEN
    RAISE EXCEPTION 'the format classes are not exactly the six rows of Annex V and the explicit "not listed"';
  END IF;

  -- Every reference into `packaging` or `packaging_markets` cascades, otherwise the demonstration reset (046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = ANY (ARRAY['packaging_format_classifications'::regclass, 'packaging_format_derogations'::regclass])
     AND c.confrelid = ANY (ARRAY['packaging'::regclass, 'packaging_markets'::regclass]) AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging or its markets without cascade: %', v_problem;
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.format_classification_recorded', 'packaging.format_classification_corrected',
                                'packaging.format_derogation_recorded', 'packaging.format_derogation_corrected')) <> 4 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
