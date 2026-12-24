// The `/v2` contract of the component facts and the plant average, over the real `/v1` handlers. The plant average is also checked on a
// populated answer of the calculation itself, because a fake database cannot cheaply make a bill of materials with plastic parts.

import { test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { computePlantYearAverage } from '../../../packages/packaging-master/src/plant-average.mjs';
import { S4B_RECYCLED_CONTENT_DESCRIPTORS } from '../src/v2-contract-s4b-recycled-content.mjs';
import { runCase } from './v2-contract-fixture.mjs';

const FACTS = 'GET /v2/packaging/:id/component-facts';
const AVERAGE = 'GET /v2/manufacturing-plants/:plantCode/recycled-content-average';

test(`${FACTS} answers what its contract says and refuses the roles /v2 refuses`, async () => {
  await runCase(S4B_RECYCLED_CONTENT_DESCRIPTORS, {
    key: FACTS, expectItems: false,
    responders: [
      // The packaging exists (the handler asks before it reads the components, since 946fd95).
      [/SELECT 1 FROM packaging WHERE tenant_id = \$1 AND id = \$2/u, [{ '?column?': 1 }]],
      [/SELECT DISTINCT l\.component_id/u, [{ component_id: 'c1' }, { component_id: 'c2' }, { component_id: 'c3' }]],
      [/component_kind_statements_current/u, [{ row: { component_id: 'c1', component_kind: 'integrated', stated_on: '2026-01-01' } }]],
      [/recycled_content_origin_statements_current/u, [{ row: { component_id: 'c1', collected_country: 'DE', recycled_country: null, stated_on: '2026-01-01' } }]],
    ],
  });
});

test(`${AVERAGE} answers what its contract says and refuses the roles /v2 refuses`, async () => {
  const { entry } = await runCase(S4B_RECYCLED_CONTENT_DESCRIPTORS, {
    key: AVERAGE, query: '?year=2026', expectItems: false,
    responders: [
      [/FROM manufacturing_plants/u, [{ '?column?': 1 }]],
      [/packaging_plant_production_current/u, [{ row: { packaging_id: 'p-1', plant_code: 'PL-1', calendar_year: 2026, units_produced: 10 } }]],
      [/FROM packaging WHERE tenant_id = \$1 AND id = ANY/u, []],
      [/packaging_epr_categories_current/u, []],
      [/FROM boms b/u, []],
    ],
  });
  const profile = { category: 'other_plastic', plasticMassG: '10', recycledPlasticMassG: '3.5', annexIICategory: 2 };
  const body = computePlantYearAverage({
    plantCode: 'PL-1', calendarYear: 2026,
    production: [{ packagingId: 'p-1', plantCode: 'PL-1', calendarYear: 2026, unitsProduced: 1000 }, { packagingId: 'p-2', plantCode: 'PL-1', calendarYear: 2026, unitsProduced: 5 }, { packagingId: 'p-3', plantCode: 'PL-1', calendarYear: 2026, unitsProduced: 5 }],
    profiles: { 'p-1': profile, 'p-2': { category: 'excluded_x' }, 'p-3': null },
  });
  await assertMatchesContract(entry, { status: 200, headers: {}, body });
});
