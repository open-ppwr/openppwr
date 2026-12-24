// Inputs of the compostability rules (Article 9(1), 9(4)) and of the recycled content rules per plant and year (Article 7(1), 7(2)),
// read for a whole assessment run.
//
// The per-packaging readers (`loadCompostability`, `loadPlantYearAverage`) issue several statements for every packaging or plant.
// This reader fetches each table once for the run and hands the rows to the SAME calculations (`compostabilityResult`,
// `loadPlantYearAverage`, `deriveCompostabilityInputs`, `deriveRecycledContentPlantInputs`), so the route and the assessment cannot
// show one number to a person and decide another. A value that is not determined is `null`, never a default.
//
// The year of the plant average is the calendar year of the assessment date: the plants that made the packaging in that year.

import { standingRows } from './reuse-route-kit.mjs';
import { loadCitableEvidence } from './evidence-scope.mjs';
import { compostabilityResult } from './compostability-service.mjs';
import { loadPlantYearAverage } from './recycled-content-plants-service.mjs';
import { COMPOSTABILITY_EVIDENCE_TYPE } from '../../../packages/packaging-master/src/compostability.mjs';
import { deriveCompostabilityInputs, deriveRecycledContentPlantInputs } from '../../../packages/packaging-master/src/prepared-acts-inputs.mjs';
import { RECORDED_MARKETS_ACTIVE } from './market-origin.mjs';

// The implementing act of Article 7(8) in the dictionary of adopted acts (empty until an act is adopted).
export const RECYCLED_CONTENT_ACT_ID = 'ACT-IMPL-7-8-10';

function group(rows, key) {
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row[key])) grouped.set(row[key], []);
    grouped.get(row[key]).push(row);
  }
  return grouped;
}

/**
 * @param packagingRows  the packagings of the run (rows with an `id`)
 * @returns `{ compostabilityInputs(id), recycledContentInputs(id, category) }`; each returns a plain `{ 'derived.…': value }` object.
 */
export async function loadPreparedActsInputsForRun(client, tenantId, packagingRows, { at = new Date() } = {}) {
  const ids = packagingRows.map((row) => row.id);
  const year = at.getUTCFullYear();
  if (ids.length === 0) {
    return { compostabilityInputs: () => ({}), recycledContentInputs: () => ({}) };
  }
  const where = 't.packaging_id = ANY($2::text[])';
  const [declarations, industrial, home, requirements, production] = await Promise.all([
    standingRows(client, tenantId, 'art91_format_declarations', where, [ids]),
    standingRows(client, tenantId, 'industrial_compostability_statements', where, [ids]),
    standingRows(client, tenantId, 'home_composting_statements', where, [ids]),
    standingRows(client, tenantId, 'home_composting_requirement_facts', where, [ids]),
    standingRows(client, tenantId, 'packaging_plant_production', `${where} AND t.calendar_year = $3`, [ids, year]),
  ]);
  const marketRows = (await client.query(
    `SELECT packaging_id, country_code FROM ${RECORDED_MARKETS_ACTIVE} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = ANY($2::text[]) ORDER BY packaging_id, country_code`,
    [tenantId, ids],
  )).rows;
  const citable = await loadCitableEvidence(client, tenantId, ids, { at, evidenceTypes: [COMPOSTABILITY_EVIDENCE_TYPE] });
  const categoryRows = (await client.query(
    'SELECT packaging_id, annex_ii_category FROM packaging_epr_categories_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])',
    [tenantId, ids],
  )).rows;
  const act = (await client.query(
    'SELECT entered_into_force_on::text AS entered_into_force_on FROM commission_act_references WHERE act_id = $1',
    [RECYCLED_CONTENT_ACT_ID],
  )).rows[0];
  const actReference = act ? { enteredIntoForceOn: act.entered_into_force_on } : null;

  const declarationsOf = group(declarations, 'packagingId');
  const industrialOf = group(industrial, 'packagingId');
  const homeOf = group(home, 'packagingId');
  const requirementsOf = group(requirements, 'packagingId');
  const marketsOf = group(marketRows, 'packaging_id');
  const productionOf = group(production, 'packagingId');
  const categoriesOf = group(categoryRows, 'packaging_id');

  // One average per plant and year for the run, however many packagings the plant made.
  const plantAverages = new Map();
  const averageOf = async (plantCode) => {
    if (!plantAverages.has(plantCode)) plantAverages.set(plantCode, await loadPlantYearAverage(client, tenantId, plantCode, year));
    return plantAverages.get(plantCode);
  };
  const plantsOf = new Map();
  for (const [id, rows] of productionOf) plantsOf.set(id, [...new Set(rows.map((row) => row.plantCode))].sort());
  const perPlantOf = new Map();
  for (const [id, plantCodes] of plantsOf) {
    perPlantOf.set(id, await Promise.all(plantCodes.map(async (plantCode) => ({ plantCode, result: await averageOf(plantCode) }))));
  }

  return {
    compostabilityInputs(id) {
      const result = compostabilityResult({
        declarations: declarationsOf.get(id) ?? [], industrialRows: industrialOf.get(id) ?? [], homeRows: homeOf.get(id) ?? [],
        requirements: requirementsOf.get(id) ?? [], markets: (marketsOf.get(id) ?? []).map((row) => row.country_code), citable: citable.get(id) ?? new Set(), at,
      });
      return deriveCompostabilityInputs(result);
    },
    recycledContentInputs(id, category) {
      const own = categoriesOf.get(id) ?? [];
      const annexIICategory = own.length === 1 ? Number(own[0].annex_ii_category) : null;
      const perPlant = perPlantOf.get(id) ?? [];
      const common = { packagingId: id, category: category ?? null, annexIICategory, perPlant, act: actReference, at };
      return {
        ...deriveRecycledContentPlantInputs({ ...common, paragraph: 'art_7_1' }).inputs,
        ...deriveRecycledContentPlantInputs({ ...common, paragraph: 'art_7_2' }).inputs,
      };
    },
  };
}
