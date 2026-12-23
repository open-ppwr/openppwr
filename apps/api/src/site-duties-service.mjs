// Write and read paths for the premises and duty registers (migration 072): Articles 28, 32 and 33 and Annex VI, Part C,
// of Regulation (EU) 2025/40. The text and its reading are quoted in the migration; the calculation is
// `packages/packaging-master/src/site-duties.mjs`.
//
// The engine assesses packaging; these duties bind a premises, so the result is a separate completeness calculation with its
// own read route per operator and no rule of the K1 package. A missing statement is UNKNOWN, never a failure; a failure needs
// a recorded "not fulfilled" for a duty that applies and whose date has come. The "shall endeavour" provisions give information.

import { defineRegister, notFound, operatorScope } from './append-only-register.mjs';
import { readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { SITE_DUTY_KINDS, computeSiteDuties } from '../../../packages/packaging-master/src/site-duties.mjs';

const OUTCOMES = Object.freeze(['fulfilled', 'not_fulfilled', 'not_applicable']);
const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidenceId = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const REFERENCE = { type: 'text', max: 200, required: true };

export const distributionSites = defineRegister({
  prefix: 'DISTRIBUTION_SITE',
  table: 'distribution_sites',
  entityType: 'distribution_site',
  subject: 'operator and premises',
  audit: { recorded: 'operator.distribution_site_recorded', corrected: 'operator.distribution_site_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'siteReference', column: 'site_reference', ...REFERENCE },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'horecaSector', column: 'horeca_sector', type: 'boolean' },
    { name: 'salesAreaM2', column: 'sales_area_m2', type: 'number', min: 0, exclusiveMin: true, max: 9999999999, scale: 2 },
    { name: 'makesBeveragesTakeAway', column: 'makes_beverages_take_away', type: 'boolean' },
    { name: 'makesReadyFoodTakeAway', column: 'makes_ready_food_take_away', type: 'boolean' },
    { name: 'offersRefill', column: 'offers_refill', type: 'boolean' },
    statedOn, evidenceId,
  ],
  identity: ['siteReference'],
  originalKey: ['siteReference'],
  auditFields: ['siteReference', 'countryCode', 'statedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
});

export const siteDutyStatements = defineRegister({
  prefix: 'SITE_DUTY_STATEMENT',
  table: 'site_duty_statements',
  entityType: 'site_duty_statement',
  subject: 'operator, premises and duty',
  audit: { recorded: 'operator.site_duty_statement_recorded', corrected: 'operator.site_duty_statement_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'siteReference', column: 'site_reference', ...REFERENCE },
    { name: 'dutyKind', column: 'duty_kind', type: 'enum', values: SITE_DUTY_KINDS, required: true },
    { name: 'outcome', column: 'outcome', type: 'enum', values: OUTCOMES, required: true },
    { name: 'rulesUpdatedOn', column: 'rules_updated_on', type: 'date', appliesWhen: (values) => values.dutyKind === 'art_28_1_refill_rules_informed', notApplicableDetail: 'only the duty of Article 28(1) has a date the rules for refill were updated' },
    statedOn, evidenceId,
  ],
  identity: ['siteReference', 'dutyKind'],
  originalKey: ['siteReference', 'dutyKind'],
  auditFields: ['siteReference', 'dutyKind', 'outcome', 'statedOn'],
  filters: [
    { param: 'dutyKind', column: 'duty_kind', type: 'enum', values: SITE_DUTY_KINDS },
    { param: 'outcome', column: 'outcome', type: 'enum', values: OUTCOMES },
  ],
  extraCodes: ['OUTCOME_NOT_ACCEPTED', 'SITE_UNKNOWN'],
  validate(values, { fail: failWith }) {
    if (values.outcome === 'not_applicable' && values.dutyKind !== 'art_28_3_containers_not_free_of_charge') {
      throw failWith('OUTCOME_NOT_ACCEPTED', 'Outcome "not_applicable" is accepted only for the duty of Article 28(3); whether any other duty applies follows from the facts of the premises, not from a statement.');
    }
  },
  // A statement names a premises the operator has recorded.
  async check(client, { identity, scope, input, fail: failWith }) {
    const site = await client.query(
      'SELECT 1 FROM distribution_sites WHERE tenant_id = $1 AND operator_id = $2 AND site_reference = $3 LIMIT 1',
      [identity.tenantId, scope.columns.operator_id, input.siteReference]);
    if (!site.rowCount) throw failWith('SITE_UNKNOWN', 'Field "siteReference" names no premises of this operator; record the premises first.');
  },
});

export const SITE_REGISTERS = Object.freeze({ distributionSites, siteDutyStatements });

export async function loadSiteDutyResults(client, tenantId, operatorId, { at = new Date() } = {}) {
  const exists = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [tenantId, operatorId]);
  if (!exists.rowCount) throw notFound();
  const sites = await standingRows(client, tenantId, 'distribution_sites', 't.operator_id = $2', [operatorId]);
  const statements = await standingRows(client, tenantId, 'site_duty_statements', 't.operator_id = $2', [operatorId]);
  const microStatements = await standingRows(client, tenantId, 'operator_micro_enterprise_statements', 't.operator_id = $2', [operatorId]);
  return computeSiteDuties({ operatorId, sites, statements, microStatements, at });
}

export function registerSiteDutiesRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requireUuid, withTenantTransaction } = deps;
  const scopeOf = (request) => requireUuid(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v1/economic-operators/:id/distribution-sites', register: distributionSites, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v1/economic-operators/:id/site-duty-statements', register: siteDutyStatements, scopeOf, permission: 'gap:manage' });
  app.get('/v1/economic-operators/:id/site-duty-results', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const operatorId = scopeOf(request);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => ({ informationOnly: true, ...(await loadSiteDutyResults(client, request.identity.tenantId, operatorId, { at })) })));
  }));
}
