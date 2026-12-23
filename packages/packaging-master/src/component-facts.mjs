// Two facts about the components of a packaging that the text asks for and does not let the product derive.
//
// Article 6(9), lines 676-677: "Where a unit of packaging includes integrated components, the assessment of compliance with
//   the design for recycling criteria and with the recycled-at-scale requirements shall include all integrated components. A
//   separate assessment shall be carried out for integrated components that can become separated from each other as a result
//   of mechanical stress during transportation or sorting." and "Where a unit of packaging includes separate components, the
//   assessment [...] shall be carried out separately for each separate component." Whether a component is integrated or
//   separate is the operator's statement (`integrated` / `separate`); the criteria that the assessment applies are in
//   delegated acts that do not exist, so nothing here decides compliance.
//
// Article 7(3), lines 722-725: recycled content "shall be recovered from post-consumer plastic waste that: (a) has been
//   collected within the Union [...] or that has been collected in a third country [...]; and (b) where applicable, has been
//   recycled in an installation located within the Union [...] or [...] in a third country". The statement records the
//   country in which the waste was collected and the country of the installation that recycled it, as ISO 3166-1 codes. The
//   equivalence of third-country rules is the subject of the implementing act of Article 7(10), which does not exist; no
//   verdict is drawn from the codes.

import { currentRows } from './reuse-systems.mjs';

export const COMPONENT_KINDS = Object.freeze(['integrated', 'separate']);

// For each component the current statement, or null. A component with no statement is listed under `notStated`, never
// defaulted to either kind.
export function computeComponentKinds({ componentIds = [], statements = [] } = {}) {
  const current = new Map(currentRows(statements).map((row) => [row.componentId, row]));
  const items = componentIds.map((componentId) => ({ componentId, componentKind: current.get(componentId)?.componentKind ?? null }));
  return {
    items,
    notStated: items.filter((item) => item.componentKind === null).map((item) => item.componentId).sort(),
    integratedComponentIds: items.filter((item) => item.componentKind === 'integrated').map((item) => item.componentId).sort(),
    separateComponentIds: items.filter((item) => item.componentKind === 'separate').map((item) => item.componentId).sort(),
  };
}

// The origin of the recycled content of each plastic component. Both countries are the operator's statements; a country the
// operator did not state is null and is named.
export function computeRecycledOrigin({ componentIds = [], statements = [] } = {}) {
  const current = new Map(currentRows(statements).map((row) => [row.componentId, row]));
  const items = componentIds.map((componentId) => {
    const row = current.get(componentId);
    return { componentId, collectedCountry: row?.collectedCountry ?? null, recycledCountry: row?.recycledCountry ?? null, stated: row !== undefined };
  });
  return {
    items,
    notStated: items.filter((item) => !item.stated).map((item) => item.componentId).sort(),
    incomplete: items.filter((item) => item.stated && (item.collectedCountry === null || item.recycledCountry === null)).map((item) => item.componentId).sort(),
  };
}
