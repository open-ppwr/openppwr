// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptor of the minimisation result of one packaging (Article 10 and Annex IV): `loadMinimisationResult` and
// `minimisationInputs` (`minimisation-service.mjs`, `packages/packaging-master/src/minimisation.mjs`). The register routes
// beside it (`minimisation-assessments`, `minimisation-criteria`) are segments m and are mirrored by their own descriptors.

import { MINIMISATION_CRITERIA } from '../../../packages/packaging-master/src/minimisation.mjs';
import { TEXT_ID, closed, enumOf, recordDescriptor } from './v2-contract-s4b-kit.mjs';
import { array } from './v2-shapes.mjs';

const COUNT = { type: ['integer', 'null'], minimum: 0 };
const BOOLEAN_OR_NULL = { type: ['boolean', 'null'] };
const NUMBER_OR_NULL = { type: ['number', 'null'] };
const MISSING_ELEMENTS = ['assessment', 'minimum_weight', 'minimum_volume', 'calculation', 'batch_variation', 'method_and_standards', 'evidence', 'reusable_art_11', 'criteria'];

export const S4B_MINIMISATION_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/minimisation': recordDescriptor({
    summary: 'Read the minimisation result of one packaging: whether the assessment of Article 10 is stated and complete, what is missing and the figures the rules read; at sets the day',
    permission: 'read',
    query: { at: { type: 'string', format: 'date', description: 'The day the result is read for, YYYY-MM-DD between 2000-01-01 and 2100-12-31; today when left out.' } },
    schema: closed({
      packagingId: TEXT_ID, assessmentStated: { type: 'boolean' }, complete: BOOLEAN_OR_NULL,
      missing: array(enumOf(MISSING_ELEMENTS)), criteriaMissing: array(enumOf(MINIMISATION_CRITERIA)), substitutionOnly: array(enumOf(MINIMISATION_CRITERIA)),
      apparentFeature: closed({
        state: enumOf(['none', 'excepted', 'unexcepted'], { nullable: true }), exceptionA: BOOLEAN_OR_NULL, exceptionB: BOOLEAN_OR_NULL, count: COUNT,
        reason: enumOf(['art_10_2_application_date_unresolved'], { nullable: true }),
      }),
      shortfalls: closed({ reductionNotInvestigatedCount: COUNT, materialSubstitutionOnlyCount: COUNT }),
      weightExcessG: NUMBER_OR_NULL, volumeExcessCm3: NUMBER_OR_NULL,
      inputs: closed({
        'derived.minimisationAssessmentComplete': BOOLEAN_OR_NULL,
        'derived.minimisationMissingElements': array(enumOf(MISSING_ELEMENTS)),
        'derived.minimisationApparentFeatureUnexceptedCount': COUNT,
        'derived.minimisationReductionNotInvestigatedCount': COUNT,
        'derived.minimisationMaterialSubstitutionOnlyCount': COUNT,
      }),
    }),
    errors: [400, 401, 404, 429],
  }),
});
