-- Statement kinds added by review R1b (rules split so that a missing record cannot hide a recorded violation).
--   * art_17_2_e_manufacturer_acts_contrary: Article 17(2), point (e) obliges the authorised representative to terminate the mandate "if the
--     manufacturer acts contrary to its obligations"; the rule on the termination applies only after this event is recorded.
--   * art_12_1_deposit_system_art_50_1: the packaging is subject to a deposit and return system "referred to in Article 50(1)" (single-use plastic
--     beverage bottles and single-use metal beverage containers up to three litres). Article 12(1), fourth subparagraph is restricted to it.
-- The constraint is replaced, not edited in place, because migration 080 may already have been applied.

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
  'art_55_2_information_up_to_date_and_by_listed_means',
  'art_17_2_e_manufacturer_acts_contrary', 'art_12_1_deposit_system_art_50_1'));
