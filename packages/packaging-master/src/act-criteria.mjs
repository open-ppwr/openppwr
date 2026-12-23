// The place for criteria that a Commission act has not yet supplied.
//
// Twelve obligations of Regulation (EU) 2025/40 depend on a criterion, a grade, a label specification or a calculation that is
// the content of an act (delegated or implementing) that is not adopted. The product holds no criterion for them and invents
// none. What it holds is a SLOT: an assessment of a packaging (`packaging_act_assessments`) that names the act whose criterion
// it applies, with a foreign key to the dictionary of adopted acts (`commission_act_references`). The dictionary is empty in
// this release, so an assessment cannot be written: the slot is shaped and closed. A later release that adopts an act adds one
// row to the dictionary in its own migration, and only then can an assessment under that act be recorded.
//
// The table below mirrors the obligations register (`scripts/validation/ppwr-obligations.json`) for the twelve positions; a test
// compares the two, so a position whose act becomes adopted, or whose act changes, fails the test until this table follows.

export const ACT_ASSESSMENT_PROVISIONS = Object.freeze({
  art_6_3_recyclability_grade: Object.freeze({ actIds: Object.freeze(['ACT-DEL-6-4', 'ACT-IMPL-6-5']), citation: 'Article 6(3)' }),
  art_7_11_recycled_content_calculation: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-7-8-10']), citation: 'Article 7(11)' }),
  art_12_1_material_label: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-12-6-7']), citation: 'Article 12(1), first subparagraph' }),
  art_12_1_substances_marking: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-12-7-SUBSTANCES']), citation: 'Article 12(1), second subparagraph' }),
  art_12_2_reusable_label: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-12-6-7']), citation: 'Article 12(2)' }),
  art_12_4_recycled_content_label: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-12-6-7', 'ACT-IMPL-7-8-10']), citation: 'Article 12(4)' }),
  art_12_5_label_presentation: Object.freeze({ actIds: Object.freeze(['ACT-IMPL-12-6-7']), citation: 'Article 12(5)' }),
});

// The twelve positions. `assessmentProvision` is the slot an assessment under the act would use; null where the position has
// no per-packaging assessment (the criterion is design guidance, a period, a rule for pools or a method of calculation).
export const ACT_CRITERION_POSITIONS = Object.freeze([
  { positionId: 'PPWR-A06-1', citation: 'Article 6(1) and 6(2)', actIds: ['ACT-DEL-6-4', 'ACT-IMPL-6-5'], assessmentProvision: null },
  { positionId: 'PPWR-A06-3', citation: 'Article 6(3)', actIds: ['ACT-DEL-6-4', 'ACT-IMPL-6-5'], assessmentProvision: 'art_6_3_recyclability_grade' },
  { positionId: 'PPWR-A06-4', citation: 'Article 6(4), last subparagraph', actIds: ['ACT-DEL-6-4'], assessmentProvision: null },
  { positionId: 'PPWR-A07-11', citation: 'Article 7(11)', actIds: ['ACT-IMPL-7-8-10'], assessmentProvision: 'art_7_11_recycled_content_calculation' },
  { positionId: 'PPWR-A09-3', citation: 'Article 9(3)', actIds: ['ACT-DEL-6-4'], assessmentProvision: null },
  { positionId: 'PPWR-A12-1', citation: 'Article 12(1), first subparagraph', actIds: ['ACT-IMPL-12-6-7'], assessmentProvision: 'art_12_1_material_label' },
  { positionId: 'PPWR-A12-1-SUBSTANCES', citation: 'Article 12(1), second subparagraph', actIds: ['ACT-IMPL-12-7-SUBSTANCES'], assessmentProvision: 'art_12_1_substances_marking' },
  { positionId: 'PPWR-A12-2', citation: 'Article 12(2)', actIds: ['ACT-IMPL-12-6-7'], assessmentProvision: 'art_12_2_reusable_label' },
  { positionId: 'PPWR-A12-4', citation: 'Article 12(4)', actIds: ['ACT-IMPL-12-6-7', 'ACT-IMPL-7-8-10'], assessmentProvision: 'art_12_4_recycled_content_label' },
  { positionId: 'PPWR-A12-5', citation: 'Article 12(5)', actIds: ['ACT-IMPL-12-6-7'], assessmentProvision: 'art_12_5_label_presentation' },
  { positionId: 'PPWR-A29-12', citation: 'Article 29(12)', actIds: ['ACT-DEL-29-12'], assessmentProvision: null },
  { positionId: 'PPWR-A30-1', citation: 'Article 30(1)', actIds: ['ACT-IMPL-REUSE-METHOD'], assessmentProvision: null },
].map((position) => Object.freeze({ ...position, actIds: Object.freeze([...position.actIds]) })));

// The acts the slots wait for, with the due date the obligations register gives each (an obligation, not a prediction).
export const ACT_TITLES = Object.freeze({
  'ACT-DEL-6-4': Object.freeze({ title: 'Delegated acts on design-for-recycling criteria', citation: 'Article 6(4)', dueDate: '2028-01-01' }),
  'ACT-IMPL-6-5': Object.freeze({ title: 'Implementing acts on recyclability performance grades', citation: 'Article 6(5)', dueDate: '2030-01-01' }),
  'ACT-IMPL-7-8-10': Object.freeze({ title: 'Implementing act on the calculation and verification methodology for recycled content', citation: 'Article 7(8)', dueDate: '2026-12-31' }),
  'ACT-IMPL-12-6-7': Object.freeze({ title: 'Implementing acts on the harmonised label and its specifications', citation: 'Article 12(6) and 12(7), first subparagraph', dueDate: '2026-08-12' }),
  'ACT-IMPL-12-7-SUBSTANCES': Object.freeze({ title: 'Implementing act on the marking of substances of concern', citation: 'Article 12(7), second subparagraph', dueDate: '2030-01-01' }),
  'ACT-DEL-29-12': Object.freeze({ title: 'Delegated act on pooling arrangements of final distributors', citation: 'Article 29(12)', dueDate: '2028-01-01' }),
  'ACT-IMPL-REUSE-METHOD': Object.freeze({ title: 'Implementing act on the calculation of the re-use targets', citation: 'Article 30(3)', dueDate: '2027-06-30' }),
});

// One entry per position: what it waits for, and whether every act it needs is in the dictionary. `adoptedActIds` are the
// `act_id` values of `commission_act_references`. A position whose acts are all in the dictionary is `open_for_assessment`
// (a criterion exists to be applied); in this release the dictionary is empty, so every position `waits_for_act`.
export function describeActCriteria({ adoptedActIds = [] } = {}) {
  const adopted = new Set(adoptedActIds);
  return ACT_CRITERION_POSITIONS.map((position) => {
    const missing = position.actIds.filter((id) => !adopted.has(id));
    return {
      positionId: position.positionId,
      citation: position.citation,
      assessmentProvision: position.assessmentProvision,
      state: missing.length === 0 ? 'open_for_assessment' : 'waits_for_act',
      waitsFor: missing.map((id) => ({ actId: id, ...ACT_TITLES[id] })),
    };
  });
}
