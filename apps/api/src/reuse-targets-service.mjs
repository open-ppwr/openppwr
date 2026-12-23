// Write and read paths for the transport packaging classification (migration 073): Article 29 of Regulation (EU) 2025/40
// and Decision (EU) 2026/429. The text and its reading are quoted in the migration; the calculation is
// `packages/packaging-master/src/reuse-targets.mjs`. The result is information only: the 40 % and 10 % shares are not
// computed, because the implementing act of Article 30(3) that defines the units has not been adopted.

import { defineRegister, packagingScope } from './append-only-register.mjs';
import { readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { TRANSPORT_FLOWS, TRANSPORT_FORMATS, computeReuseTargets } from '../../../packages/packaging-master/src/reuse-targets.mjs';
import { loadReuseSystemResult } from './reuse-systems-service.mjs';

const onFormat = (format) => (values) => values.transportFormat === format;

export const transportClassifications = defineRegister({
  prefix: 'TRANSPORT_CLASSIFICATION',
  table: 'transport_packaging_classifications',
  entityType: 'transport_packaging_classification',
  subject: 'packaging and flow',
  audit: { recorded: 'packaging.transport_classification_recorded', corrected: 'packaging.transport_classification_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'flowKind', column: 'flow_kind', type: 'enum', values: TRANSPORT_FLOWS, required: true },
    { name: 'transportFormat', column: 'transport_format', type: 'enum', values: TRANSPORT_FORMATS, required: true },
    { name: 'transportUse', column: 'transport_use', type: 'boolean' },
    { name: 'palletStabilisationUse', column: 'pallet_stabilisation_use', type: 'boolean', appliesWhen: onFormat('pallet_wrapping_or_strap'), notApplicableDetail: 'only a pallet wrapping or strap serves stabilisation (Decision (EU) 2026/429)' },
    { name: 'dangerousGoods', column: 'dangerous_goods', type: 'boolean' },
    { name: 'customDesignedMachinery', column: 'custom_designed_machinery', type: 'boolean' },
    { name: 'flexibleFoodFeedContact', column: 'flexible_food_feed_contact', type: 'boolean', appliesWhen: onFormat('flexible_format'), notApplicableDetail: 'only a flexible format is covered by Article 29(4), point (c)' },
    { name: 'cardboardBox', column: 'cardboard_box', type: 'boolean', appliesWhen: onFormat('box'), notApplicableDetail: 'only a box is covered by Article 29(4), point (d)' },
    // Article 29(13): two statements of the operator that uses the packaging, valid for the calendar year of statedOn.
    { name: 'microEnterprise', column: 'micro_enterprise', type: 'boolean' },
    { name: 'atMostOneThousandKg', column: 'at_most_one_thousand_kg', type: 'boolean' },
    { name: 'statedOn', column: 'stated_on', type: 'date', required: true },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['flowKind'],
  originalKey: ['flowKind'],
  auditFields: ['flowKind', 'transportFormat', 'statedOn'],
  filters: [{ param: 'flowKind', column: 'flow_kind', type: 'enum', values: TRANSPORT_FLOWS }],
});

export const TRANSPORT_REGISTERS = Object.freeze({ transportClassifications });

export async function loadReuseTargets(client, tenantId, packagingId, { at = new Date() } = {}) {
  const packaging = (await client.query('SELECT reusable FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId])).rows[0];
  if (!packaging) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
  const classifications = await standingRows(client, tenantId, 'transport_packaging_classifications', 't.packaging_id = $2', [packagingId]);
  const system = await loadReuseSystemResult(client, tenantId, packagingId, { at });
  return computeReuseTargets({ classifications, reusable: packaging.reusable ?? null, reuseSystemStated: system.systemStated, at });
}

export function registerReuseTargetsRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requirePkgId, withTenantTransaction } = deps;
  registerAppendOnlyRoutes(app, deps, { path: '/v1/packaging/:id/transport-classifications', register: transportClassifications, scopeOf: (request) => requirePkgId(request.params.id) });
  app.get('/v1/packaging/:id/reuse-targets', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const packagingId = requirePkgId(request.params.id);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => ({ packagingId, ...(await loadReuseTargets(client, request.identity.tenantId, packagingId, { at })) })));
  }));
}
