// Write and read paths for the re-use system registers (migration 070): Articles 26 and 27 and Annex VI, Parts A and B,
// of Regulation (EU) 2025/40. The text and the reading of it are quoted in the migration; the calculation is
// `packages/packaging-master/src/reuse-systems.mjs`.
//
// Four registers hang from a row of `reuse_systems` (059): the facts that exempt an open loop system, the Member States
// where the system is in place and its collection incentive, the points of Annex VI the operator states, and the written
// confirmations of the participants. Nothing here decides whether a system meets a point: the operator states it, and a
// point that is not stated is UNKNOWN in the calculation, never "not met".
//
// Lineage. A correction of a system is a new row of `reuse_systems` with a new identifier, so a statement belongs to the row
// it was made against. A result reads across the whole chain of corrections of the system (its ancestors and descendants) and
// takes the newest statement per subject; the list route of a register shows only the rows of the identifier in its path.

import { defineRegister, notFound } from './append-only-register.mjs';
import { newestPerIdentity, readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { computeAnnexViPoints, computeReuseSystemObligations, reuseSystemInputs, REUSE_REQUIREMENT_POINTS } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

export const CONFIRMATION_STATUSES = Object.freeze(['requested', 'received', 'refused']);
export const PARTICIPANT_ACTIONS = Object.freeze(['system_operator', 'collects', 'reconditions', 'distributes', 'transports', 'fills', 'packs', 'offers_to_end_users']);
export const REQUIREMENT_POINT_NAMES = Object.freeze([...REUSE_REQUIREMENT_POINTS]);

const reuseSystemScope = Object.freeze({
  kind: 'reuse_system',
  columns: ['reuse_system_id'],
  async load(client, tenantId, systemId) {
    const found = await client.query('SELECT 1 FROM reuse_systems WHERE tenant_id = $1 AND id = $2', [tenantId, systemId]);
    if (!found.rowCount) throw notFound();
    return { columns: { reuse_system_id: systemId } };
  },
});
const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidenceId = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const DESCRIPTION = (name, column, max, appliesWhen, detail) => ({ name, column, type: 'text', max, appliesWhen, notApplicableDetail: detail });

export const reuseSystemFacts = defineRegister({
  prefix: 'REUSE_SYSTEM_FACT',
  table: 'reuse_system_facts',
  entityType: 'reuse_system_fact',
  subject: 'reuse system',
  audit: { recorded: 'reuse_system.fact_recorded', corrected: 'reuse_system.fact_corrected' },
  scope: reuseSystemScope,
  fields: [
    { name: 'hasSystemOperator', column: 'has_system_operator', type: 'boolean' },
    { name: 'establishedBeforeEntryIntoForce', column: 'established_before_entry_into_force', type: 'boolean' },
    statedOn, evidenceId,
  ],
  originalKey: [],
  auditFields: ['hasSystemOperator', 'establishedBeforeEntryIntoForce', 'statedOn'],
  extraCodes: ['STATES_NOTHING'],
  validate(values, { fail: failWith }) {
    if (values.hasSystemOperator === null && values.establishedBeforeEntryIntoForce === null) {
      throw failWith('STATES_NOTHING', 'State at least one of "hasSystemOperator" and "establishedBeforeEntryIntoForce"; a record that states neither says nothing.');
    }
  },
});

export const reuseSystemMarkets = defineRegister({
  prefix: 'REUSE_SYSTEM_MARKET',
  table: 'reuse_system_markets',
  entityType: 'reuse_system_market',
  subject: 'reuse system and Member State',
  audit: { recorded: 'reuse_system.market_recorded', corrected: 'reuse_system.market_corrected' },
  scope: reuseSystemScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'usesExistingSystem', column: 'uses_existing_system', type: 'boolean' },
    { name: 'hasCollectionIncentive', column: 'has_collection_incentive', type: 'boolean' },
    DESCRIPTION('incentiveDescription', 'incentive_description', 2000, (values) => values.hasCollectionIncentive === true, 'a description of the incentive needs "hasCollectionIncentive" true'),
    statedOn, evidenceId,
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'usesExistingSystem', 'hasCollectionIncentive', 'statedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  extraCodes: ['STATES_NOTHING'],
  validate(values, { fail: failWith }) {
    if (values.usesExistingSystem === null && values.hasCollectionIncentive === null) {
      throw failWith('STATES_NOTHING', 'State at least one of "usesExistingSystem" and "hasCollectionIncentive"; a record that states neither says nothing.');
    }
  },
});

export const reuseSystemRequirements = defineRegister({
  prefix: 'REUSE_SYSTEM_REQUIREMENT',
  table: 'reuse_system_requirements',
  entityType: 'reuse_system_requirement',
  subject: 'reuse system and requirement point',
  audit: { recorded: 'reuse_system.requirement_recorded', corrected: 'reuse_system.requirement_corrected' },
  scope: reuseSystemScope,
  fields: [
    { name: 'requirementPoint', column: 'requirement_point', type: 'enum', values: REQUIREMENT_POINT_NAMES, required: true },
    { name: 'isMet', column: 'is_met', type: 'boolean', required: true },
    { name: 'basisDescription', column: 'basis_description', type: 'text', max: 2000 },
    statedOn, evidenceId,
  ],
  identity: ['requirementPoint'],
  originalKey: ['requirementPoint'],
  derived: [{ name: 'requirementPart', column: 'requirement_part' }],
  auditFields: ['requirementPoint', 'isMet', 'statedOn'],
  filters: [{ param: 'requirementPoint', column: 'requirement_point', type: 'enum', values: REQUIREMENT_POINT_NAMES }],
});

export const reuseSystemConfirmations = defineRegister({
  prefix: 'REUSE_SYSTEM_CONFIRMATION',
  table: 'reuse_system_confirmations',
  entityType: 'reuse_system_confirmation',
  subject: 'reuse system, participant and action',
  audit: { recorded: 'reuse_system.confirmation_recorded', corrected: 'reuse_system.confirmation_corrected' },
  scope: reuseSystemScope,
  fields: [
    { name: 'participantOperatorId', column: 'participant_operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    { name: 'participantAction', column: 'participant_action', type: 'enum', values: PARTICIPANT_ACTIONS, required: true },
    { name: 'confirmationStatus', column: 'confirmation_status', type: 'enum', values: CONFIRMATION_STATUSES, required: true },
    { name: 'requestedOn', column: 'requested_on', type: 'date', required: true },
    { name: 'confirmedOn', column: 'confirmed_on', type: 'date', requiredWhen: (values) => values.confirmationStatus === 'received', appliesWhen: (values) => values.confirmationStatus === 'received', notApplicableDetail: 'only a received confirmation has a date of confirmation' },
    evidenceId,
  ],
  identity: ['participantOperatorId', 'participantAction'],
  originalKey: ['participantOperatorId', 'participantAction'],
  auditFields: ['participantOperatorId', 'participantAction', 'confirmationStatus', 'requestedOn', 'confirmedOn'],
  filters: [
    { param: 'confirmationStatus', column: 'confirmation_status', type: 'enum', values: CONFIRMATION_STATUSES },
    { param: 'participantOperatorId', column: 'participant_operator_id', type: 'uuid' },
  ],
  validate(values, { fail: failWith }) {
    if (values.confirmedOn !== null && values.confirmedOn < values.requestedOn) {
      throw failWith('PERIOD_INVALID', 'Field "confirmedOn" is earlier than "requestedOn"; a confirmation cannot be given before it was requested.');
    }
  },
});

export const REUSE_SYSTEM_REGISTERS = Object.freeze({ reuseSystemFacts, reuseSystemMarkets, reuseSystemRequirements, reuseSystemConfirmations });

// ---------------------------------------------------------------------------------------------------
// Reading

const LINEAGE = `
  WITH RECURSIVE chain(id) AS (
    SELECT id FROM reuse_systems WHERE tenant_id = $1 AND id = $2
    UNION
    SELECT v.id FROM chain c
      JOIN reuse_systems s ON s.tenant_id = $1 AND (s.id = c.id OR s.supersedes_id = c.id)
      CROSS JOIN LATERAL (VALUES (s.id), (s.supersedes_id)) AS v(id)
     WHERE v.id IS NOT NULL
  )
  SELECT id FROM chain`;

// The standing row of the system and the newest statements across its chain of corrections.
async function loadSystem(client, tenantId, systemId) {
  const chain = (await client.query(LINEAGE, [tenantId, systemId])).rows.map((row) => row.id);
  if (!chain.length) throw notFound();
  const where = 't.reuse_system_id = ANY($2::uuid[])';
  const [systems, facts, markets, requirements, confirmations] = await Promise.all([
    standingRows(client, tenantId, 'reuse_systems', 't.id = ANY($2::uuid[])', [chain]),
    standingRows(client, tenantId, 'reuse_system_facts', where, [chain]),
    standingRows(client, tenantId, 'reuse_system_markets', where, [chain]),
    standingRows(client, tenantId, 'reuse_system_requirements', where, [chain]),
    standingRows(client, tenantId, 'reuse_system_confirmations', where, [chain]),
  ]);
  return {
    system: systems.at(-1) ?? null,
    facts: newestPerIdentity(facts, () => 'one').filter(Boolean),
    marketRows: newestPerIdentity(markets, (row) => row.countryCode),
    requirements: newestPerIdentity(requirements, (row) => row.requirementPoint),
    confirmations: newestPerIdentity(confirmations, (row) => `${row.participantOperatorId}:${row.participantAction}`),
  };
}

// What a rule reads about the system of one packaging, as of `at`. Used by the route below and by the assessment.
export async function loadReuseSystemResult(client, tenantId, packagingId, { at = new Date() } = {}) {
  const packaging = (await client.query('SELECT reusable FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId])).rows[0];
  if (!packaging) throw notFound();
  const day = at.toISOString().slice(0, 10);
  const declaration = (await client.query(
    'SELECT reuse_system_id FROM packaging_reuse_declarations_current WHERE tenant_id = $1 AND packaging_id = $2 AND reuse_system_id IS NOT NULL ORDER BY seq DESC LIMIT 1',
    [tenantId, packagingId])).rows[0];
  const markets = (await client.query(
    `SELECT DISTINCT country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets
      WHERE tenant_id = $1 AND packaging_id = $2 AND (first_made_available_on IS NULL OR first_made_available_on <= $3::date) AND (withdrawn_on IS NULL OR withdrawn_on > $3::date)`,
    [tenantId, packagingId, day])).rows.map((row) => row.country_code);
  const loaded = declaration ? await loadSystem(client, tenantId, declaration.reuse_system_id) : null;
  return computeReuseSystemObligations({
    reusable: packaging.reusable ?? null, system: loaded?.system ?? null, facts: loaded?.facts ?? null, marketRows: loaded?.marketRows ?? [],
    requirements: loaded?.requirements ?? [], confirmations: loaded?.confirmations ?? [], packagingMarkets: markets, at,
  });
}

export function registerReuseSystemsRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requirePkgId, requireUuid, withTenantTransaction } = deps;
  const scopeOf = (request) => requireUuid(request.params.systemId);
  for (const [segment, register] of [['facts', reuseSystemFacts], ['markets', reuseSystemMarkets], ['requirements', reuseSystemRequirements], ['confirmations', reuseSystemConfirmations]]) {
    registerAppendOnlyRoutes(app, deps, { path: `/v2/reuse-systems/:systemId/${segment}`, register, scopeOf });
  }
  // The points of Annex VI for one system, with the exemptions that apply and the reason of every status.
  app.get('/v2/reuse-systems/:systemId/annex-vi-points', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const systemId = requireUuid(request.params.systemId);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => {
      const loaded = await loadSystem(client, request.identity.tenantId, systemId);
      return { reuseSystemId: systemId, loopType: loaded.system?.loopType ?? null, informationOnly: true, points: computeAnnexViPoints({ loopType: loaded.system?.loopType ?? null, facts: loaded.facts[0] ?? null, requirements: loaded.requirements, at }) };
    }));
  }));
  // What the rules of Articles 26 and 27 read about the re-use system of one packaging.
  app.get('/v2/packaging/:id/reuse-system-obligations', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const packagingId = requirePkgId(request.params.id);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => {
      const result = await loadReuseSystemResult(client, request.identity.tenantId, packagingId, { at });
      return { packagingId, ...result, inputs: reuseSystemInputs(result) };
    }));
  }));
}

