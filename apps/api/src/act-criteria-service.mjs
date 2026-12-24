// The place for criteria that a Commission act has not yet supplied (migration 096). The slot table is
// `packaging_act_assessments`; its foreign key points at `commission_act_references`, the dictionary of adopted acts, which is
// empty in this release. The register refuses an act that is not in the dictionary with a code of its own before the database
// refuses it, so in this release no assessment can be written. The list route shows the twelve positions and the act each waits
// for. Nothing here is a result: there is no verdict to give before an act sets a criterion.

import { defineRegister, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import { ACT_ASSESSMENT_PROVISIONS, describeActCriteria } from '../../../packages/packaging-master/src/act-criteria.mjs';

export const packagingActAssessments = defineRegister({
  prefix: 'ACT_ASSESSMENT',
  table: 'packaging_act_assessments',
  entityType: 'packaging_act_assessment',
  subject: 'packaging, provision and act',
  audit: { recorded: 'packaging.act_assessment_recorded', corrected: 'packaging.act_assessment_corrected' },
  scope: packagingScope,
  extraCodes: ['ACT_NOT_ADOPTED', 'ACT_PROVISION_MISMATCH'],
  fields: [
    { name: 'actId', column: 'act_id', type: 'text', max: 64, pattern: /^ACT-[A-Z0-9-]{3,60}$/u, required: true },
    { name: 'provision', column: 'provision', type: 'enum', values: Object.keys(ACT_ASSESSMENT_PROVISIONS), required: true },
    { name: 'criterionReference', column: 'criterion_reference', type: 'text', max: 300, required: true },
    { name: 'criterionMet', column: 'criterion_met', type: 'boolean', required: true },
    { name: 'statedOn', column: 'stated_on', type: 'date', required: true },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['provision', 'actId'],
  originalKey: ['provision', 'actId'],
  auditFields: ['provision', 'actId', 'criterionMet', 'statedOn'],
  filters: [{ param: 'provision', column: 'provision', type: 'enum', values: Object.keys(ACT_ASSESSMENT_PROVISIONS) }],
  async check(client, { input, fail }) {
    if (!ACT_ASSESSMENT_PROVISIONS[input.provision].actIds.includes(input.actId)) {
      throw fail('ACT_PROVISION_MISMATCH', 'Field "actId" names an act that does not supply the criterion of this provision.');
    }
    const adopted = await client.query('SELECT 1 FROM commission_act_references WHERE act_id = $1', [input.actId]);
    if (!adopted.rowCount) throw fail('ACT_NOT_ADOPTED', 'Field "actId" names an act that is not in the dictionary of adopted acts; no criterion exists to assess against.');
  },
});

export async function loadActCriteria(client) {
  const adopted = (await client.query('SELECT act_id FROM commission_act_references ORDER BY act_id')).rows.map((row) => row.act_id);
  return { adoptedActIds: adopted, positions: describeActCriteria({ adoptedActIds: adopted }), informationOnly: true };
}

export function registerActCriteriaRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requirePkgId, withTenantTransaction } = deps;
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/act-assessments', register: packagingActAssessments, scopeOf: (request) => requirePkgId(request.params.id), permission: 'gap:manage' });
  app.get('/v2/act-criteria', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    response.json(await withTenantTransaction(pool, request.identity, (client) => loadActCriteria(client)));
  }));
}
