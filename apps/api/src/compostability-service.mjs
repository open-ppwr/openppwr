// Article 9(1) and 9(4) of Regulation (EU) 2025/40 (migration 094): the formats, the industrial and the home composting
// statements, and the Member State requirement. The text and the reading are quoted in the migration and in
// `packages/packaging-master/src/compostability.mjs`; this file records the statements and reads the result.
//
// From 2028-02-12 an unstated format is UNKNOWN with a named reason: a missing record is never "not applicable". The statement
// "none of the Article 9(1) formats" is recorded per packaging (CSV import, or `POST /v1/compostability/none-of-the-formats` for
// several packagings), each with its own record and audit event.

import { RECORDED_MARKETS_ACTIVE } from './market-origin.mjs';
import { defineRegister, packagingScope } from './append-only-register.mjs';
import { readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { loadCitableEvidence } from './evidence-scope.mjs';
import { bulkColumn, bulkSpec } from './prepared-acts-kit.mjs';
import {
  ART_9_1_APPLIES_FROM, COMPOSTABILITY_EVIDENCE_TYPE, buildCompostabilitySection, computeArt91Format, computeCompostabilityDocumentation,
  computeHomeComposting, computeIndustrialCompostability,
} from '../../../packages/packaging-master/src/compostability.mjs';

const STANDARD = { name: 'standardReference', column: 'standard_reference', type: 'text', max: 300 };
const STATED_ON = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const EVIDENCE = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const compatibleFields = [
  { name: 'compatible', column: 'compatible', type: 'boolean', required: true },
  { ...STANDARD, requiredWhen: (values) => values.compatible === true },
  STATED_ON,
  { ...EVIDENCE, requiredWhen: (values) => values.compatible === true },
];

export const art91Formats = defineRegister({
  prefix: 'ART91_FORMAT',
  table: 'art91_format_declarations',
  entityType: 'art91_format_declaration',
  subject: 'packaging',
  audit: { recorded: 'packaging.art91_format_recorded', corrected: 'packaging.art91_format_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'beverageBagOrSoftSingleServeUnit', column: 'beverage_bag_or_soft_single_serve_unit', type: 'boolean' },
    { name: 'stickyLabelFruitVegetables', column: 'sticky_label_fruit_vegetables', type: 'boolean' },
    STATED_ON, EVIDENCE,
  ],
  identity: [],
  originalKey: [],
  auditFields: ['beverageBagOrSoftSingleServeUnit', 'stickyLabelFruitVegetables', 'statedOn'],
  validate(values, { fail }) {
    if (values.beverageBagOrSoftSingleServeUnit === null && values.stickyLabelFruitVegetables === null) {
      throw fail('FIELD_REQUIRED', 'At least one of "beverageBagOrSoftSingleServeUnit" and "stickyLabelFruitVegetables" must be stated; state both false for "none of the formats".');
    }
  },
});

export const industrialCompostability = defineRegister({
  prefix: 'INDUSTRIAL_COMPOSTABILITY',
  table: 'industrial_compostability_statements',
  entityType: 'industrial_compostability_statement',
  subject: 'packaging',
  audit: { recorded: 'packaging.industrial_compostability_recorded', corrected: 'packaging.industrial_compostability_corrected' },
  scope: packagingScope,
  fields: compatibleFields,
  identity: [],
  originalKey: [],
  auditFields: ['compatible', 'statedOn'],
});

export const homeCompostability = defineRegister({
  prefix: 'HOME_COMPOSTABILITY',
  table: 'home_composting_statements',
  entityType: 'home_composting_statement',
  subject: 'packaging and Member State',
  audit: { recorded: 'packaging.home_composting_recorded', corrected: 'packaging.home_composting_corrected' },
  scope: packagingScope,
  fields: [{ name: 'countryCode', column: 'country_code', type: 'country', required: true }, ...compatibleFields],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'compatible', 'statedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
});

export const homeCompostingRequirements = defineRegister({
  prefix: 'HOME_COMPOSTING_REQUIREMENT',
  table: 'home_composting_requirement_facts',
  entityType: 'home_composting_requirement_fact',
  subject: 'packaging and Member State',
  audit: { recorded: 'packaging.home_composting_requirement_recorded', corrected: 'packaging.home_composting_requirement_corrected' },
  scope: packagingScope,
  fields: [{ name: 'countryCode', column: 'country_code', type: 'country', required: true }, { name: 'required', column: 'required', type: 'boolean', required: true }, STATED_ON, EVIDENCE],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'required', 'statedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
});

export const COMPOSTABILITY_REGISTERS = Object.freeze({ art91Formats, industrialCompostability, homeCompostability, homeCompostingRequirements });

// The result for one packaging, as the route and the assessment inputs read it.
export async function loadCompostability(client, tenantId, packagingId, { at = new Date() } = {}) {
  const found = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
  if (!found.rowCount) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
  const where = 't.packaging_id = $2';
  const [declarations, industrialRows, homeRows, requirements] = await Promise.all([
    standingRows(client, tenantId, 'art91_format_declarations', where, [packagingId]),
    standingRows(client, tenantId, 'industrial_compostability_statements', where, [packagingId]),
    standingRows(client, tenantId, 'home_composting_statements', where, [packagingId]),
    standingRows(client, tenantId, 'home_composting_requirement_facts', where, [packagingId]),
  ]);
  const markets = (await client.query(`SELECT country_code FROM ${RECORDED_MARKETS_ACTIVE} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = $2 ORDER BY country_code`, [tenantId, packagingId])).rows.map((row) => row.country_code);
  const citable = (await loadCitableEvidence(client, tenantId, [packagingId], { at, evidenceTypes: [COMPOSTABILITY_EVIDENCE_TYPE] })).get(packagingId) ?? new Set();
  return compostabilityResult({ declarations, industrialRows, homeRows, requirements, markets, citable, at });
}

// The calculation on rows already read: one packaging by `loadCompostability`, a whole run by `assessment-prepared-acts-inputs.mjs`.
export function compostabilityResult({ declarations, industrialRows, homeRows, requirements, markets, citable, at = new Date() }) {
  const format = computeArt91Format({ declaration: declarations[0] ?? null });
  const industrial = computeIndustrialCompostability({ statements: industrialRows.map((row) => ({ ...row, compostingKind: 'industrial' })), citableEvidenceIds: citable });
  const home = computeHomeComposting({ markets, requirements, statements: homeRows.map((row) => ({ ...row, compostingKind: 'home' })), citableEvidenceIds: citable });
  const documentation = computeCompostabilityDocumentation({ format, industrial, home });
  const day = at.toISOString().slice(0, 10);
  return {
    appliesFrom: ART_9_1_APPLIES_FROM,
    inForce: day >= ART_9_1_APPLIES_FROM,
    format, industrial, home, documentation,
    section: buildCompostabilitySection({ format, industrial, home, documentation }),
    // Before the date the rule does not run; the figures are shown as information.
    informationOnly: day < ART_9_1_APPLIES_FROM,
  };
}

const MAX_BULK_PACKAGINGS = 200;

// "None of the formats of Article 9(1)" for several packagings: one record and one audit event per packaging, written by the
// register itself. A packaging that already has a statement keeps it (the statement of a format is never overwritten here).
export async function recordNoneOfTheFormats(pool, identity, { packagingIds, statedOn, evidenceId = null }, { now = new Date() } = {}) {
  if (!Array.isArray(packagingIds) || packagingIds.length === 0 || packagingIds.length > MAX_BULK_PACKAGINGS || new Set(packagingIds).size !== packagingIds.length
      || !packagingIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)) {
    throw Object.assign(new Error(`"packagingIds" must be a list of 1 to ${MAX_BULK_PACKAGINGS} different packaging identifiers.`), { code: 'ART91_FORMAT_FIELD_INVALID', status: 422 });
  }
  // A stored file is bound to the requirement of ONE packaging, so one file cannot document the statement of several: the first record would be
  // written and the second refused with 422, a half-saved run. The request is refused whole, before any write.
  if (evidenceId !== null && evidenceId !== undefined && packagingIds.length > 1) {
    throw Object.assign(new Error('"evidenceId" can be named for one packaging only: a stored file belongs to the packaging of its requirement. Record the statement without a file, or for each packaging on its own.'), { code: 'ART91_FORMAT_FIELD_INVALID', status: 422 });
  }
  const results = [];
  for (const packagingId of packagingIds) {
    try {
      const stored = await art91Formats.record(pool, identity, packagingId, { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn, evidenceId }, { now });
      results.push({ packagingId, status: 'recorded', recordId: stored.id });
    } catch (error) {
      if (error?.code === 'ART91_FORMAT_ALREADY_RECORDED') results.push({ packagingId, status: 'already_recorded' });
      else if (error?.code === 'RESOURCE_NOT_FOUND') results.push({ packagingId, status: 'packaging_not_found' });
      else throw error;
    }
  }
  return { statedOn, results, recorded: results.filter((item) => item.status === 'recorded').length };
}

export function registerCompostabilityRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requirePkgId, withTenantTransaction } = deps;
  const scopeOf = (request) => requirePkgId(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/art91-formats', register: art91Formats, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/industrial-compostability', register: industrialCompostability, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/home-composting', register: homeCompostability, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/home-composting-requirements', register: homeCompostingRequirements, scopeOf });
  app.get('/v2/packaging/:id/compostability', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const packagingId = requirePkgId(request.params.id);
    const at = readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => ({ packagingId, ...(await loadCompostability(client, request.identity.tenantId, packagingId, { at })) })));
  }));
  app.post('/v2/compostability/none-of-the-formats', rateLimit('gapWrite'), express.json({ limit: '64kb' }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'packaging:write');
    response.status(201).json(await recordNoneOfTheFormats(pool, request.identity, request.body ?? {}));
  }));
}

// Bulk descriptors for `bulk-registers.mjs` (the first CSV column is packaging_id).
export const COMPOSTABILITY_BULK_REGISTERS = Object.freeze([
  bulkSpec({
    key: 'art91-formats', title: 'Formats of Article 9(1): none, or which', permission: 'packaging:write',
    columns: [
      bulkColumn('beverage_bag_or_soft_single_serve_unit', 'beverageBagOrSoftSingleServeUnit', 'boolean'),
      bulkColumn('sticky_label_fruit_vegetables', 'stickyLabelFruitVegetables', 'boolean'),
      bulkColumn('stated_on', 'statedOn', 'date', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { booleans: ['beverageBagOrSoftSingleServeUnit', 'stickyLabelFruitVegetables'] },
    record: (pool, identity, packagingId, body, options) => art91Formats.record(pool, identity, packagingId, body, options),
  }),
  bulkSpec({
    key: 'industrial-compostability', title: 'Industrial composting statements (Article 9(1), 9(4))', permission: 'packaging:write',
    columns: [
      bulkColumn('compatible', 'compatible', 'boolean', { required: true }),
      bulkColumn('standard_reference', 'standardReference', 'text'),
      bulkColumn('stated_on', 'statedOn', 'date', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { booleans: ['compatible'] },
    record: (pool, identity, packagingId, body, options) => industrialCompostability.record(pool, identity, packagingId, body, options),
  }),
  bulkSpec({
    key: 'home-composting', title: 'Home composting statements per Member State (Article 9(1))', permission: 'packaging:write',
    columns: [
      bulkColumn('country_code', 'countryCode', 'country', { required: true }),
      bulkColumn('compatible', 'compatible', 'boolean', { required: true }),
      bulkColumn('standard_reference', 'standardReference', 'text'),
      bulkColumn('stated_on', 'statedOn', 'date', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { booleans: ['compatible'] },
    record: (pool, identity, packagingId, body, options) => homeCompostability.record(pool, identity, packagingId, body, options),
  }),
  bulkSpec({
    key: 'home-composting-requirements', title: 'Member State requirement for home composting (Article 9(1))', permission: 'packaging:write',
    columns: [
      bulkColumn('country_code', 'countryCode', 'country', { required: true }),
      bulkColumn('required', 'required', 'boolean', { required: true }),
      bulkColumn('stated_on', 'statedOn', 'date', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { booleans: ['required'] },
    record: (pool, identity, packagingId, body, options) => homeCompostingRequirements.record(pool, identity, packagingId, body, options),
  }),
]);
