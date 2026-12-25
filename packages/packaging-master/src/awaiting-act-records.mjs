// SPDX-License-Identifier: Apache-2.0
//
// The closed value sets of the records behind migrations 126 to 129: data collected for duties whose criterion or method waits for a
// Commission act. Nothing is computed from them.

/** Annex II, Table 4 of Regulation (EU) 2025/40, in the order of the table. */
export const DESIGN_PARAMETERS = Object.freeze(['additives', 'labels', 'sleeves', 'closures_small_components', 'adhesives', 'colours', 'material_composition', 'barriers_coatings', 'inks_lacquers_printing_coding', 'product_residues_ease_of_emptying', 'ease_of_dismantling']);

const COMPONENT_PARAMETERS = Object.freeze(['labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'ease_of_dismantling']);

/** Which optional fact belongs to which parameter. The CHECK constraints of migration 126 say the same. */
export const DESIGN_FIELD_PARAMETERS = Object.freeze({
  materialDescription: Object.freeze(['labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'barriers_coatings']),
  adhesiveType: Object.freeze(['labels']),
  coveragePercent: Object.freeze(['labels', 'sleeves']),
  separableByEndUser: COMPONENT_PARAMETERS,
  separableInProcessing: COMPONENT_PARAMETERS,
  firmlyAttached: Object.freeze(['closures_small_components', 'ease_of_dismantling']),
  washableAdhesive: Object.freeze(['adhesives']),
  containsSubstancesOfConcern: Object.freeze(['inks_lacquers_printing_coding']),
});

export const EU_MEMBER_STATES = Object.freeze(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);

/** Article 29(7)(a) to (e), and the own brand of Article 29(6), third subparagraph. */
export const BEVERAGE_SALES_PARTS = Object.freeze(['art_29_7_a', 'art_29_7_b', 'art_29_7_c', 'art_29_7_d', 'art_29_7_e', 'own_brand']);

export const REUSE_REPORT_STATES = Object.freeze(['submitted', 'not_submitted']);

/** The published draft of the implementing act of Article 44(14). Not adopted: what is taken from it may change. */
export const EPR_DRAFT_REFERENCE = 'Ares(2026)7688068';
export const PERSON_TYPES = Object.freeze(['legal_person', 'natural_person']);
/** Category numbers of Annex II, Part A of the draft that Table 1 of Annex II of the Regulation does not have. */
export const DRAFT_REPORT_CATEGORY_CODES = Object.freeze(['4.1', '5.1', '10.1', '12.1', '14.1', '15.1', '23']);
