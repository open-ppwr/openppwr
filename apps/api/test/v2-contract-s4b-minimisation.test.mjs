// The `/v2` contract of the minimisation result, over the real `/v1` handler: with nothing stated and with a stated assessment.

import { test } from 'node:test';
import { S4B_MINIMISATION_DESCRIPTORS } from '../src/v2-contract-s4b-minimisation.mjs';
import { runCase } from './v2-contract-fixture.mjs';

const KEY = 'GET /v2/packaging/:id/minimisation';
const packaging = [/FROM packaging WHERE/u, [{ '?column?': 1, reusable: true, volume: 250.5 }]];
const stated = {
  assessed_on: '2026-01-01', minimum_weight_g: 12.5, minimum_volume_cm3: 200, calculation_description: 'c', batch_variation_description: 'b', assessment_method_description: 'm',
  perceived_volume_feature: true, design_or_trademark_protected: false, geographical_indication_or_quality_scheme: false, reusable_art_11_taken_into_account: true, evidence_id: null,
  supersedes_id: null,
};
const criterion = { criterion: 'logistics', design_requirement_description: 'd', identification_method_description: 'i', reasons_description: 'r', reduction_opportunities_investigated: false, relies_on_material_substitution_only: true, stated_on: '2026-01-01' };

test(`${KEY} with nothing stated answers what its contract says and refuses the roles /v2 refuses`, async () => {
  await runCase(S4B_MINIMISATION_DESCRIPTORS, { key: KEY, expectItems: false, responders: [packaging, [/minimisation_assessments_current/u, []], [/minimisation_assessment_criteria_current/u, []], [/evidence/u, []]] });
});

test(`${KEY}?at= with a stated assessment answers what its contract says`, async () => {
  await runCase(S4B_MINIMISATION_DESCRIPTORS, {
    key: KEY, query: '?at=2030-06-01', expectItems: false, roleMatrix: false,
    responders: [packaging, [/minimisation_assessments_current/u, [{ row: stated }]], [/minimisation_assessment_criteria_current/u, [{ row: criterion }]], [/evidence/u, []]],
  });
});
