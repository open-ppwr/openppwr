// Article 7(1) to (3) and Article 6(9) of Regulation (EU) 2025/40 (migration 093): manufacturing plants, the pieces a plant made
// in a year, the kind of a component (integrated or separate) and the origin of the recycled content. The text and its reading
// are quoted in the migration and in `packages/packaging-master/src/plant-average.mjs`.
//
// The average per manufacturing plant and year is a WORKING calculation: the methodology that verifies it is the implementing act
// of Article 7(8), which is not adopted. The answer is information only; it names every packaging it could not use, with a reason,
// and never counts one as zero.

import { defineRegister, operatorScope, packagingScope } from './append-only-register.mjs';
import { readAssessmentDate, registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { bulkColumn, bulkSpec, calendarYear, componentScope } from './prepared-acts-kit.mjs';
import { computeMassBalance, computeRecycledContentCategory, computeRecycledShare } from '../../../packages/packaging-master/src/index.mjs';
import { computeComponentKinds, computeRecycledOrigin } from '../../../packages/packaging-master/src/component-facts.mjs';
import { computePlantYearAverage } from '../../../packages/packaging-master/src/plant-average.mjs';

const STATED_ON = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
// No control character anywhere in a plant code (NUL, tab, line break): the code is printed in reports and reaches the database as text.
const PLANT_CODE_PATTERN = /^[^\s\p{Cc}](?:[^\p{Cc}]{0,62}[^\s\p{Cc}])?$/u;

export const manufacturingPlants = defineRegister({
  prefix: 'MANUFACTURING_PLANT',
  table: 'manufacturing_plants',
  entityType: 'manufacturing_plant',
  subject: 'operator and plant code',
  audit: { recorded: 'operator.manufacturing_plant_recorded', corrected: 'operator.manufacturing_plant_corrected' },
  scope: operatorScope,
  extraCodes: ['PLANT_CODE_TAKEN'],
  fields: [
    { name: 'plantCode', column: 'plant_code', type: 'text', max: 64, pattern: PLANT_CODE_PATTERN, required: true },
    { name: 'plantName', column: 'plant_name', type: 'text', max: 300 },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
  ],
  identity: ['plantCode'],
  originalKey: ['plantCode'],
  auditFields: ['plantCode', 'countryCode'],
  // A plant code names one plant in the tenant: the production rows name the plant by its code only.
  async check(client, { identity, scope, input, fail }) {
    const taken = await client.query(
      'SELECT 1 FROM manufacturing_plants WHERE tenant_id = $1 AND plant_code = $2 AND operator_id <> $3 AND supersedes_id IS NULL',
      [identity.tenantId, input.plantCode, scope.columns.operator_id],
    );
    if (taken.rowCount) throw fail('PLANT_CODE_TAKEN', 'This plant code names a plant of another operator in this tenant; plant codes are unique per tenant.', 409);
  },
});

export const plantProduction = defineRegister({
  prefix: 'PLANT_PRODUCTION',
  table: 'packaging_plant_production',
  entityType: 'packaging_plant_production',
  subject: 'packaging, plant and year',
  audit: { recorded: 'packaging.plant_production_recorded', corrected: 'packaging.plant_production_corrected' },
  scope: packagingScope,
  extraCodes: ['PLANT_NOT_FOUND'],
  fields: [
    { name: 'plantCode', column: 'plant_code', type: 'text', max: 64, pattern: PLANT_CODE_PATTERN, required: true },
    calendarYear(),
    { name: 'unitsProduced', column: 'units_produced', type: 'integer', min: 1, max: Number.MAX_SAFE_INTEGER, required: true },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['plantCode', 'calendarYear'],
  originalKey: ['plantCode', 'calendarYear'],
  auditFields: ['plantCode', 'calendarYear', 'unitsProduced'],
  async check(client, { identity, input, fail }) {
    const plant = await client.query('SELECT 1 FROM manufacturing_plants WHERE tenant_id = $1 AND plant_code = $2', [identity.tenantId, input.plantCode]);
    if (!plant.rowCount) throw fail('PLANT_NOT_FOUND', 'Field "plantCode" names no manufacturing plant of this tenant; record the plant first.');
  },
});

export const componentKinds = defineRegister({
  prefix: 'COMPONENT_KIND',
  table: 'component_kind_statements',
  entityType: 'component_kind_statement',
  subject: 'component',
  audit: { recorded: 'component.kind_statement_recorded', corrected: 'component.kind_statement_corrected' },
  scope: componentScope,
  fields: [{ name: 'componentKind', column: 'component_kind', type: 'enum', values: ['integrated', 'separate'], required: true }, STATED_ON],
  identity: [],
  originalKey: [],
  auditFields: ['componentKind', 'statedOn'],
});

export const recycledOrigins = defineRegister({
  prefix: 'RECYCLED_ORIGIN',
  table: 'recycled_content_origin_statements',
  entityType: 'recycled_content_origin_statement',
  subject: 'component',
  audit: { recorded: 'component.recycled_origin_recorded', corrected: 'component.recycled_origin_corrected' },
  scope: componentScope,
  fields: [
    { name: 'collectedCountry', column: 'collected_country', type: 'country' },
    { name: 'recycledCountry', column: 'recycled_country', type: 'country' },
    STATED_ON,
  ],
  identity: [],
  originalKey: [],
  auditFields: ['collectedCountry', 'recycledCountry', 'statedOn'],
  validate(values, { fail }) {
    if (values.collectedCountry === null && values.recycledCountry === null) {
      throw fail('FIELD_REQUIRED', 'At least one of "collectedCountry" and "recycledCountry" must be stated.');
    }
  },
});

export const PLANT_REGISTERS = Object.freeze({ manufacturingPlants, plantProduction, componentKinds, recycledOrigins });

// ---------------------------------------------------------------------------------------------------------------------
// The average per plant and year.

export async function loadBomLines(client, tenantId, packagingIds) {
  const result = await client.query(
    `SELECT b.packaging_id, l.component_id, c.supplier_id AS component_supplier_id, l.quantity_base, l.quantity_kind, c.mass_g,
            c.recycled_content_pct AS component_recycled_pct, m.is_plastic, m.polymer_code, m.recycled_content_pct AS material_recycled_pct
       FROM boms b
       JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
       JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
       JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
      WHERE b.tenant_id = $1 AND b.status = 'approved' AND b.packaging_id = ANY($2::text[])
        AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')`,
    [tenantId, packagingIds],
  );
  const byPackaging = new Map();
  for (const line of result.rows) {
    if (!byPackaging.has(line.packaging_id)) byPackaging.set(line.packaging_id, []);
    byPackaging.get(line.packaging_id).push({
      componentId: line.component_id,
      supplierId: line.component_supplier_id ?? null,
      quantityBase: line.quantity_base === null ? null : Number(line.quantity_base),
      quantityKind: line.quantity_kind,
      componentMassG: line.mass_g === null ? null : Number(line.mass_g),
      isPlastic: line.is_plastic,
      polymerCode: line.polymer_code ?? null,
      recycledContentPct: line.component_recycled_pct === null ? null : Number(line.component_recycled_pct),
      materialRecycledContentPct: line.material_recycled_pct === null ? null : Number(line.material_recycled_pct),
    });
  }
  return byPackaging;
}

// What the average needs of one packaging: its Article 7(1) category and the plastic and recycled plastic mass per piece, from
// the approved bill of materials. A packaging whose category or masses the data does not decide gets a reason, not a default.
export function buildPackagingProfile({ lines, declaredMassG, singleUseBeverageBottle, contactSensitivity, annexIICategory }) {
  const balance = computeMassBalance({ declaredMassG, lines });
  const category = computeRecycledContentCategory({ lines, totalMassG: balance.computedMassG ?? balance.declaredMassG ?? null, singleUseBeverageBottle, contactSensitivity });
  const share = computeRecycledShare({ lines });
  const masses = share.status === 'COMPUTED';
  return {
    category: category.category, categoryReason: category.reason,
    // Article 7(5)(b): a plastic part below 5 % of the unit weight is outside paragraphs 1 and 2, so the average counts the other parts only.
    plasticMassG: masses ? share.plasticMassExcludingMinorPartsG : null,
    recycledPlasticMassG: masses ? share.recycledPlasticMassExcludingMinorPartsG : null,
    noQualifyingPlastic: masses && share.plasticMassExcludingMinorPartsG === 0,
    massReason: masses ? null : (share.indeterminateReason ?? 'plastic_mass_not_established'),
    annexIICategory,
  };
}

const notFound = () => Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });

async function requirePlant(client, tenantId, plantCode) {
  const plant = await client.query('SELECT 1 FROM manufacturing_plants WHERE tenant_id = $1 AND plant_code = $2', [tenantId, plantCode]);
  if (!plant.rowCount) throw notFound();
}

export async function loadPlantYearAverage(client, tenantId, plantCode, year) {
  await requirePlant(client, tenantId, plantCode);
  const production = (await standingRows(client, tenantId, 'packaging_plant_production', 't.plant_code = $2 AND t.calendar_year = $3', [plantCode, year]))
    .map((row) => ({ packagingId: row.packagingId, plantCode: row.plantCode, calendarYear: row.calendarYear, unitsProduced: row.unitsProduced }));
  const ids = [...new Set(production.map((row) => row.packagingId))];
  const profiles = await loadPackagingProfiles(client, tenantId, ids);
  return computePlantYearAverage({ plantCode, calendarYear: year, production, profiles });
}

// The profile of each packaging in `ids` (see `buildPackagingProfile`), from the packaging record, the approved bill of materials and the
// Annex II category. Shared by the average of one plant and by the inputs of the plant and year subjects.
export async function loadPackagingProfiles(client, tenantId, ids) {
  const profiles = new Map();
  if (ids.length === 0) return profiles;
  const packagings = (await client.query('SELECT id, mass_g, single_use_beverage_bottle, contact_sensitivity FROM packaging WHERE tenant_id = $1 AND id = ANY($2::text[])', [tenantId, ids])).rows;
  const categories = (await client.query('SELECT packaging_id, annex_ii_category FROM packaging_epr_categories_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, ids])).rows;
  const lines = await loadBomLines(client, tenantId, ids);
  for (const packaging of packagings) {
    const own = categories.filter((row) => row.packaging_id === packaging.id);
    profiles.set(packaging.id, buildPackagingProfile({
      lines: lines.get(packaging.id) ?? [],
      declaredMassG: packaging.mass_g === null ? null : Number(packaging.mass_g),
      singleUseBeverageBottle: packaging.single_use_beverage_bottle ?? null,
      contactSensitivity: packaging.contact_sensitivity ?? null,
      annexIICategory: own.length === 1 ? Number(own[0].annex_ii_category) : null,
    }));
  }
  return profiles;
}

// The facts of the components of one packaging (Article 6(9), 7(3)), as the documentation and the assessment read them.
export async function loadComponentFacts(client, tenantId, packagingId) {
  // A packaging that is not there, or is another tenant's, is not found. An empty list with 200 said that it exists and has no components.
  if (!(await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId])).rowCount) throw notFound();
  const components = (await client.query(
    `SELECT DISTINCT l.component_id FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
      WHERE b.tenant_id = $1 AND b.packaging_id = $2 AND b.status = 'approved'
        AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')
      ORDER BY l.component_id`, [tenantId, packagingId])).rows.map((row) => row.component_id);
  const [kinds, origins] = await Promise.all([
    standingRows(client, tenantId, 'component_kind_statements', 't.component_id = ANY($2::text[])', [components]),
    standingRows(client, tenantId, 'recycled_content_origin_statements', 't.component_id = ANY($2::text[])', [components]),
  ]);
  return { packagingId, componentIds: components, kinds: computeComponentKinds({ componentIds: components, statements: kinds }), origins: computeRecycledOrigin({ componentIds: components, statements: origins }) };
}

// A component identifier is the text of the bill of materials: 1 to 128 characters, none of them a control character (a NUL byte is refused by
// the database only after the request has been through the register, and a line break would reach the audit trail and the exports).
export function isComponentIdentifier(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);
}

export function registerRecycledContentPlantsRoutes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requirePkgId, requireUuid, withTenantTransaction } = deps;
  registerAppendOnlyRoutes(app, deps, { path: '/v2/economic-operators/:id/manufacturing-plants', register: manufacturingPlants, scopeOf: (request) => requireUuid(request.params.id) });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/plant-production', register: plantProduction, scopeOf: (request) => requirePkgId(request.params.id) });
  const componentOf = (request) => {
    const id = request.params.id;
    if (!isComponentIdentifier(id)) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
    return id;
  };
  registerAppendOnlyRoutes(app, deps, { path: '/v2/components/:id/kind-statements', register: componentKinds, scopeOf: componentOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/components/:id/recycled-origin', register: recycledOrigins, scopeOf: componentOf });
  app.get('/v2/manufacturing-plants/:plantCode/recycled-content-average', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const plantCode = String(request.params.plantCode);
    if (!PLANT_CODE_PATTERN.test(plantCode)) throw notFound();
    const year = Number(Array.isArray(request.query?.year) ? request.query.year[0] : request.query?.year);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => {
      // The plant first, then the parameter: a plant the caller cannot see answers the same with and without a year.
      await requirePlant(client, request.identity.tenantId, plantCode);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) {
        throw Object.assign(new Error('Parameter "year" must be a calendar year between 2000 and 2100.'), { code: 'PLANT_PRODUCTION_FIELD_INVALID', status: 422 });
      }
      return loadPlantYearAverage(client, request.identity.tenantId, plantCode, year);
    }));
  }));
  app.get('/v2/packaging/:id/component-facts', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const packagingId = requirePkgId(request.params.id);
    readAssessmentDate(request.query);
    response.json(await withTenantTransaction(pool, request.identity, (client) => loadComponentFacts(client, request.identity.tenantId, packagingId)));
  }));
}

export const PLANT_BULK_REGISTERS = Object.freeze([
  bulkSpec({
    key: 'plant-production', title: 'Pieces made per plant and year (Article 7(1))', permission: 'packaging:write',
    columns: [
      bulkColumn('plant_code', 'plantCode', 'text', { required: true }),
      bulkColumn('calendar_year', 'calendarYear', 'integer', { required: true }),
      bulkColumn('units_produced', 'unitsProduced', 'integer', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { integers: ['calendarYear', 'unitsProduced'] },
    record: (pool, identity, packagingId, body, options) => plantProduction.record(pool, identity, packagingId, body, options),
  }),
]);
