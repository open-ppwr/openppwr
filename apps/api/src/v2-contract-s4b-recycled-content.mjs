// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the component facts of one packaging (Article 6(9) and 7(3)) and of the recycled-content average of one
// manufacturing plant and year (Article 7(1)): `loadComponentFacts` and `loadPlantYearAverage` (`recycled-content-plants-service.mjs`,
// `packages/packaging-master/src/component-facts.mjs` and `plant-average.mjs`). Both are working calculations that give no verdict.

import { COMPONENT_KINDS } from '../../../packages/packaging-master/src/component-facts.mjs';
import { RECYCLED_CONTENT_CATEGORIES } from '../../../packages/packaging-master/src/plant-average.mjs';
import { TEXT_ID, closed, enumOf, nullable, recordDescriptor, text } from './v2-contract-s4b-kit.mjs';
import { COUNTRY_CODE, array } from './v2-shapes.mjs';

const COMPONENT_ID = { type: 'string', minLength: 1, maxLength: 128 };
const QUERY_DAY = { at: { type: 'string', format: 'date', description: 'The day the facts are read for, YYYY-MM-DD; today when left out.' } };
const CATEGORIES = Object.keys(RECYCLED_CONTENT_CATEGORIES);
const NULLABLE_COUNTRY = nullable(COUNTRY_CODE);
const EXACT_DECIMAL = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };
const IDS = array(TEXT_ID);

export const S4B_RECYCLED_CONTENT_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/component-facts': recordDescriptor({
    summary: 'Read the facts the operator stated about the components of one packaging: whether each is integrated or separate and where its recycled content was collected and recycled',
    permission: 'read', query: QUERY_DAY,
    schema: closed({
      packagingId: TEXT_ID, componentIds: array(COMPONENT_ID),
      kinds: closed({
        items: array(closed({ componentId: COMPONENT_ID, componentKind: enumOf(COMPONENT_KINDS, { nullable: true }) })),
        notStated: array(COMPONENT_ID), integratedComponentIds: array(COMPONENT_ID), separateComponentIds: array(COMPONENT_ID),
      }),
      origins: closed({
        items: array(closed({ componentId: COMPONENT_ID, collectedCountry: NULLABLE_COUNTRY, recycledCountry: NULLABLE_COUNTRY, stated: { type: 'boolean' } })),
        notStated: array(COMPONENT_ID), incomplete: array(COMPONENT_ID),
      }),
    }),
    errors: [400, 401, 404, 422, 429],
  }),
  'GET /v2/manufacturing-plants/:plantCode/recycled-content-average': recordDescriptor({
    summary: 'Read the average share of recycled plastic of the packaging one manufacturing plant made in a calendar year, weighted by plastic mass and pieces made, per category',
    permission: 'read',
    query: { year: { type: 'integer', minimum: 2000, maximum: 2100, description: 'The calendar year.' } },
    schema: closed({
      plantCode: text(64, { minLength: 1 }), calendarYear: { type: 'integer', minimum: 2000, maximum: 2100 },
      items: array(closed({
        category: enumOf(CATEGORIES), categoryPoint: enumOf(Object.values(RECYCLED_CONTENT_CATEGORIES), { nullable: true }), annexIICategory: { type: ['integer', 'null'] },
        packagingIds: IDS,
        // What each packaging adds to the category (its masses times the pieces made): the average is the sum of these over the sum of the plastic, so a reader can check it.
        members: array(closed({ packagingId: TEXT_ID, weightedPlasticMassG: EXACT_DECIMAL, weightedRecycledMassG: EXACT_DECIMAL })),
        units: { type: 'string', pattern: '^[0-9]+$' }, weightedPlasticMassG: EXACT_DECIMAL, weightedRecycledMassG: EXACT_DECIMAL,
        averagePercent: { type: ['string', 'null'], pattern: '^[0-9]+\\.[0-9]+$' }, averageValue: { type: ['number', 'null'] }, averageFloorValue: { type: ['number', 'null'] },
        exact: { anyOf: [closed({ numerator: { type: 'string', pattern: '^[0-9]+$' }, denominator: { type: 'string', pattern: '^[0-9]+$' } }), { type: 'null' }] },
        complete: { type: 'boolean' },
      })),
      // The masses the packaging holds are named even when the average is undetermined (null when a figure is not known), so a reader sees what is missing and what is there.
      undetermined: array(closed({ packagingId: TEXT_ID, reason: text(128, { minLength: 1 }), weightedPlasticMassG: { type: ['string', 'null'], pattern: '^[0-9]+(\\.[0-9]+)?$' }, weightedRecycledMassG: { type: ['string', 'null'], pattern: '^[0-9]+(\\.[0-9]+)?$' } })),
      excluded: array(closed({ packagingId: TEXT_ID, reason: text(128, { minLength: 1 }) })),
      complete: { type: 'boolean' }, scale: { type: 'integer', minimum: 0 }, notice: text(1000, { minLength: 1 }), informationOnly: { type: 'boolean' },
    }),
    errors: [400, 401, 404, 422, 429],
  }),
});
