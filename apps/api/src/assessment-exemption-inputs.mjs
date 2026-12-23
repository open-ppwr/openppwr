// The exemption facts (migration 066 and 077) as rule inputs.
//
// A rule of Article 7, 15(8) first sentence, 15(2)-(3) or 24(1) is left out for a packaging when the operator states a ground of
// the closed list of that provision as applying. The input is a boolean, never null: 'exempt' is true, and 'not_exempt' and
// 'not_stated' are both false, so that a packaging with no record is assessed exactly as before the table existed. The
// lists of 6(11), 7(4), 15(11) and the others are not identical and are not merged (see `derogations.mjs`).

import { computeExemptions } from '../../../packages/packaging-master/src/derogations.mjs';

export const EXEMPTION_INPUTS = Object.freeze({
  art6: 'derived.exemptionArt6Applies',
  art7: 'derived.exemptionArt7Applies',
  art12: 'derived.exemptionArt12Applies',
  art15Measures: 'derived.exemptionArt15MeasuresApplies',
  art15Documentation: 'derived.exemptionArt15DocumentationApplies',
  art15Supplier: 'derived.exemptionArt15SupplierApplies',
  art24Empty: 'derived.exemptionArt24EmptySpaceApplies',
  art29: 'derived.exemptionArt29Applies',
});

export function exemptionInputs(rows, at) {
  const result = computeExemptions({
    facts: (rows || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, groundKind: row.ground_kind, applies: row.applies, statedOn: row.stated_on })),
    at,
  });
  const inputs = {};
  for (const [provision, name] of Object.entries(EXEMPTION_INPUTS)) inputs[name] = result[provision] === 'exempt';
  return inputs;
}
