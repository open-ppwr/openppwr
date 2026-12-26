// SPDX-License-Identifier: Apache-2.0
//
// The closed value sets of the records behind migrations 130 to 132: facts the text of Regulation (EU) 2025/40 names on its own, without
// a delegated or implementing act. Nothing is computed from them.

/** Article 12(1), (2) and (4): which information a label gives. The deposit label of Article 12(1) is a packaging statement of its own. */
export const LABEL_KINDS = Object.freeze(['material_composition', 'reusable', 'recycled_content_share', 'biobased_plastic_share']);

/** Article 12(5): where a label or its information is placed. */
export const LABEL_PLACEMENTS = Object.freeze(['packaging', 'grouped_packaging', 'single_readable_code']);

/** Article 12(1), (2) and (5). */
export const DATA_CARRIER_TYPES = Object.freeze(['qr_code', 'other_digital_carrier', 'electronically_readable_code']);
export const DATA_CARRIER_PLACEMENTS = Object.freeze(['packaging', 'grouped_packaging']);

/** Article 12(2): calculation of trips and rotations, or an average estimation where the calculation is not feasible. */
export const TRIP_CALCULATIONS = Object.freeze(['trips_and_rotations', 'average_estimation', 'not_calculated']);
