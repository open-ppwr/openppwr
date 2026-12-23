// Write and read paths for the minimisation registers (migration 071): Article 10 and Annex IV of Regulation (EU) 2025/40.
// The text and its reading are quoted in the migration; the calculation is `packages/packaging-master/src/minimisation.mjs`.
//
// The operator states the assessment (the minimum weight and volume with the calculation, the facts of the two exceptions of
// Article 10(2)) and, per performance criterion of Annex IV, the design requirement that prevents a further reduction. The
// register compares no weight or volume with a limit: the text names none. The date from which Article 10(2) applies is a
// legal question (see the report of the workstream); the calculation gives no failure before 1 January 2030.

import { defineRegister, packagingScope } from './append-only-register.mjs';
import { loadCitableEvidence, MINIMISATION_EVIDENCE_TYPE } from './evidence-scope.mjs';
export { MINIMISATION_EVIDENCE_TYPE };
import { readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { MINIMISATION_CRITERIA, computeMinimisation, minimisationInputs } from '../../../packages/packaging-master/src/minimisation.mjs';

// The file that documents the assessment (Article 10(4)) is of this type. The rule of Article 10(1) names it as required
// evidence, so a requirement exists under which the right file can be uploaded (review R1b, N6).
async function checkEvidenceType(client, { identity, input, fail: failWith }) {
  if (input.evidenceId === null) return;
  const file = await client.query('SELECT evidence_type FROM evidence_files WHERE tenant_id = $1 AND id = $2', [identity.tenantId, input.evidenceId]);
  if (file.rows[0]?.evidence_type !== MINIMISATION_EVIDENCE_TYPE) {
    throw failWith('EVIDENCE_TYPE_MISMATCH', `Field "evidenceId" names a stored file that is not of the type ${MINIMISATION_EVIDENCE_TYPE}.`);
  }
}
const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidenceId = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const text = (name, column, max, extra = {}) => ({ name, column, type: 'text', max, ...extra });
const NUMBER = { type: 'number', min: 0, exclusiveMin: true, max: 99999999999, scale: 3 };
const hasFeature = (values) => values.perceivedVolumeFeature === true;
const hasProtection = (values) => values.designOrTrademarkProtected === true;
const hasIndication = (values) => values.geographicalIndicationOrQualityScheme === true;

export const minimisationAssessments = defineRegister({
  prefix: 'MINIMISATION_ASSESSMENT',
  table: 'minimisation_assessments',
  entityType: 'minimisation_assessment',
  subject: 'packaging',
  audit: { recorded: 'packaging.minimisation_assessment_recorded', corrected: 'packaging.minimisation_assessment_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'assessedOn', column: 'assessed_on', type: 'date', required: true },
    { name: 'minimumWeightG', column: 'minimum_weight_g', ...NUMBER },
    { name: 'minimumVolumeCm3', column: 'minimum_volume_cm3', ...NUMBER },
    text('calculationDescription', 'calculation_description', 4000),
    text('batchVariationDescription', 'batch_variation_description', 4000),
    text('assessmentMethodDescription', 'assessment_method_description', 4000),
    text('testResultsDescription', 'test_results_description', 4000),
    { name: 'perceivedVolumeFeature', column: 'perceived_volume_feature', type: 'boolean' },
    text('perceivedVolumeFeatureDescription', 'perceived_volume_feature_description', 1000, { appliesWhen: hasFeature, notApplicableDetail: 'a description of the feature needs "perceivedVolumeFeature" true' }),
    { name: 'designOrTrademarkProtected', column: 'design_or_trademark_protected', type: 'boolean' },
    text('designOrTrademarkReference', 'design_or_trademark_reference', 500, { appliesWhen: hasProtection, notApplicableDetail: 'it belongs to a protected design or trademark ("designOrTrademarkProtected" true)' }),
    { name: 'designOrTrademarkProtectedOn', column: 'design_or_trademark_protected_on', type: 'date', dateMin: '1900-01-01', appliesWhen: hasProtection, notApplicableDetail: 'it belongs to a protected design or trademark ("designOrTrademarkProtected" true)' },
    { name: 'requirementsWouldAlterDesignOrTrademark', column: 'requirements_would_alter_design_or_trademark', type: 'boolean', appliesWhen: hasProtection, notApplicableDetail: 'it belongs to a protected design or trademark ("designOrTrademarkProtected" true)' },
    { name: 'geographicalIndicationOrQualityScheme', column: 'geographical_indication_or_quality_scheme', type: 'boolean' },
    text('geographicalIndicationReference', 'geographical_indication_reference', 500, { appliesWhen: hasIndication, notApplicableDetail: 'it belongs to a geographical indication or quality scheme ("geographicalIndicationOrQualityScheme" true)' }),
    { name: 'reusableArt11TakenIntoAccount', column: 'reusable_art_11_taken_into_account', type: 'boolean' },
    evidenceId,
  ],
  extraCodes: ['EVIDENCE_TYPE_MISMATCH'],
  check: checkEvidenceType,
  originalKey: [],
  auditFields: ['assessedOn', 'perceivedVolumeFeature', 'designOrTrademarkProtected', 'geographicalIndicationOrQualityScheme'],
});

export const minimisationCriteria = defineRegister({
  prefix: 'MINIMISATION_CRITERION',
  table: 'minimisation_assessment_criteria',
  entityType: 'minimisation_criterion',
  subject: 'packaging and criterion',
  audit: { recorded: 'packaging.minimisation_criterion_recorded', corrected: 'packaging.minimisation_criterion_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'criterion', column: 'criterion', type: 'enum', values: MINIMISATION_CRITERIA, required: true },
    text('designRequirementDescription', 'design_requirement_description', 2000),
    text('identificationMethodDescription', 'identification_method_description', 2000),
    text('reasonsDescription', 'reasons_description', 2000),
    { name: 'reductionOpportunitiesInvestigated', column: 'reduction_opportunities_investigated', type: 'boolean' },
    { name: 'reliesOnMaterialSubstitutionOnly', column: 'relies_on_material_substitution_only', type: 'boolean' },
    statedOn, evidenceId,
  ],
  identity: ['criterion'],
  extraCodes: ['STATES_NOTHING', 'EVIDENCE_TYPE_MISMATCH'],
  check: checkEvidenceType,
  originalKey: ['criterion'],
  auditFields: ['criterion', 'statedOn'],
  filters: [{ param: 'criterion', column: 'criterion', type: 'enum', values: MINIMISATION_CRITERIA }],
  validate(values, { fail: failWith }) {
    const stated = ['designRequirementDescription', 'identificationMethodDescription', 'reasonsDescription', 'reductionOpportunitiesInvestigated', 'reliesOnMaterialSubstitutionOnly'];
    if (stated.every((name) => values[name] === null)) throw failWith('STATES_NOTHING', 'State at least one element of the criterion; a record that states nothing says nothing.');
  },
});

export const MINIMISATION_REGISTERS = Object.freeze({ minimisationAssessments, minimisationCriteria });

// The inputs the rules of Article 10 read, as of `at`.
export async function loadMinimisationResult(client, tenantId, packagingId, { at = new Date() } = {}) {
  const packaging = (await client.query('SELECT reusable, volume_cm3::float8 AS volume FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId])).rows[0];
  const assessments = await standingRows(client, tenantId, 'minimisation_assessments', 't.packaging_id = $2', [packagingId]);
  const criteria = await standingRows(client, tenantId, 'minimisation_assessment_criteria', 't.packaging_id = $2', [packagingId]);
  // The same files the run of assessments accepts: bound to this packaging, of the right type, accepted, clean, unexpired, not replaced.
  const accepted = (await loadCitableEvidence(client, tenantId, [packagingId], { at, evidenceTypes: [MINIMISATION_EVIDENCE_TYPE] })).get(packagingId);
  return computeMinimisation({ assessment: assessments.at(-1) ?? null, criteria, reusable: packaging?.reusable ?? null, packagingVolumeCm3: packaging?.volume ?? null, acceptedEvidenceIds: accepted, at });
}

export function registerMinimisationRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requirePkgId, withTenantTransaction } = deps;
  const scopeOf = (request) => requirePkgId(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v1/packaging/:id/minimisation-assessments', register: minimisationAssessments, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v1/packaging/:id/minimisation-criteria', register: minimisationCriteria, scopeOf });
  app.get('/v1/packaging/:id/minimisation', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const packagingId = requirePkgId(request.params.id);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => {
      const exists = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [request.identity.tenantId, packagingId]);
      if (!exists.rowCount) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
      const result = await loadMinimisationResult(client, request.identity.tenantId, packagingId, { at });
      return { packagingId, ...result, inputs: minimisationInputs(result) };
    }));
  }));
}
