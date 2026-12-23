-- Statement kinds added after the review of package 2026.12.10.
--
-- `packaging_statements` (migration 077) holds one yes-or-no statement per packaging and provision, made by a person. Seven kinds are added so that
-- the duties below can be recorded and read by a rule instead of being left outside the product:
--   * Article 12(1), fourth subparagraph: packaging subject to a deposit and return system "shall be marked with a clear and unambiguous label".
--     The label is the national one and its content is not judged; the statement says that the label is placed.
--   * Article 17(2), points (a), (b), (c) and (e): the tasks the authorised representative performs (point (d), the ten days, has its own rule).
--   * Article 18(2), second subparagraph: the importer who doubts conformity does not place the packaging on the market (pattern of Article 19(3)).
--   * Article 55(2): the information for end users is up to date and provided by means of the channels of the paragraph.
-- The constraint is replaced, not edited in place, because migration 077 may already have been applied.

ALTER TABLE packaging_statements DROP CONSTRAINT IF EXISTS packaging_statements_statement_kind_check;
ALTER TABLE packaging_statements ADD CONSTRAINT packaging_statements_statement_kind_check CHECK (statement_kind IN (
  'art_24_4_empty_space_minimum_necessary', 'art_15_7_information_clear_legible_not_confusable', 'art_18_4_importer_information_clear_legible_not_confusable',
  'art_12_8_marks_reviewed_not_misleading', 'art_12_1_deposit_system_packaging', 'art_35_test_methods_reliable_reproducible', 'art_36_2_tests_by_accredited_body',
  'art_39_2_declaration_languages_cover_markets_of_placing', 'art_4_4_shown_at_trade_fair_or_similar_event', 'art_4_4_visible_sign_and_not_for_sale_until_conformity',
  'art_5_5c_fluorine_proof_requested', 'art_5_5c_fluorine_proof_provided_on_request', 'art_5_6_metals_and_pfas_compliance_in_technical_documentation',
  'art_7_6_recycled_content_demonstrated_in_technical_information', 'art_16_2_contact_sensitive_union_act_documentation_provided',
  'art_19_3_distributor_doubts_conformity_before_making_available', 'art_19_3_distributor_withheld_until_conformity',
  'art_12_1_deposit_label_placed',
  'art_17_2_a_representative_keeps_declaration_and_documentation_available', 'art_17_2_b_representative_cooperates_on_non_compliance',
  'art_17_2_c_representative_provides_information_on_reasoned_request', 'art_17_2_e_representative_terminates_mandate_if_manufacturer_acts_contrary',
  'art_18_2_importer_doubts_conformity_before_placing', 'art_18_2_importer_withheld_until_conformity',
  'art_55_2_information_up_to_date_and_by_listed_means'));
COMMENT ON COLUMN packaging_statements.statement_kind IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 17(2), 18(2), 18(4), 19(3), 24(4), 35, 36(2), 39(2) and 55(2): the statement, named by article and paragraph.';
