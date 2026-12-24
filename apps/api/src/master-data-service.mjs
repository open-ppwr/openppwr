// Master data update: the import that CHANGES the catalogue (suppliers, materials, components, packaging and bills of materials),
// not only creates it. Regulation (EU) 2025/40, Article 15(4): manufacturers "shall adequately take into account changes in
// packaging design or in characteristics" and, "where the manufacturers find that the packaging's conformity could be affected",
// carry out a re-assessment. A change of mass, material, supplier or bill of materials after a design change is exactly that
// case, and until this module the product could not record it: `POST /v1/imports` only created.
//
//   executeMasterDataImport(pool, identity, { payload, ... })   called by `import-service.mjs` (`mode: 'update'`) and by
//                                                               `master-data-routes.mjs`
//
// What one request does, in one transaction (all or nothing; a failure anywhere, including the database's own refusal halfway
// through, rolls back every earlier write of the request):
//
//   * a record that does not exist is created; a record that exists and differs is updated field by field; a record that is
//     identical is skipped and counted. A field the payload does not state is left as it is; only an explicit `null` clears one;
//   * a bill of materials is never edited in place. A packaging whose lines differ from its latest approved bill gets a NEW
//     version (`bomVersion` must be higher) and the old version becomes `superseded`; identical lines are skipped. What an
//     earlier assessment was computed from stays readable;
//   * `dryRun` reads the same state and reports every difference, field by field, and writes nothing, not even a run record;
//   * the idempotency key (`Idempotency-Key`) makes a repeated request with the same content answer with the first result;
//   * every changed record has an audit event with the value before and after, and every changed packaging has an entry in
//     the change log of Article 15(4) (`packaging_change_log`, migration 055).
//
// The decision is the person's. The text sets no test for "could be affected": the finding is the manufacturer's own, so the
// product does not infer it from the kind of change. A packaging that changes (its own fields, its bill of materials, its
// composition, or a component or material it is made of, in a way that matters for conformity) therefore needs a decision in
// the request, `decisions[packagingId] = { conformityMayBeAffected, reassessmentRequired }`, or the blanket `decisions["*"]`
// that the person states for every changed packaging of the file. Without one the request is refused and lists the packagings
// that lack it; a dry run reports the same list. The change-log row carries the decision exactly as stated (the table refuses
// "may be affected" with "no re-assessment").
//
// Consequences for what already exists, all by construction:
//   * assessments, assessment results, gaps, review snapshots and dossier artifacts are never written here (the principal has
//     no UPDATE on them), so earlier assessments stay as history and a frozen dossier does not change. A change-log entry with
//     `reassessment_required` and no linked assessment is what makes the K1 rule on re-assessment answer UNKNOWN until a new
//     assessment is linked (`assessment-service.mjs`), so the old PASS does not pass for current;
//   * evidence requirements are brought in line with the new data by the existing reconciliation
//     (`evidence-requirements-service.mjs`). A requirement of a supplier that no longer supplies the packaging (or a component of
//     it) is marked `superseded`, never deleted: the old supplier's files stay with the old supplier and the new supplier gets
//     requirements of its own, so the new supplier does not read the old files and the old supplier does not take part in the
//     new data. A supplier that returns gets its requirement back.

import { createHash, randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { normaliseQuantity } from '@openppwr/packaging-domain';
import { COMPONENT_SUPPLIER_EVIDENCE_TYPES, reconcileEvidenceRequirements } from './evidence-requirements-service.mjs';
import {
  isStorableBomQuantity, optionalNonNegative, optionalPositive, packagingMass, packagingVolume,
  supportedPackagingLevels, supportedQuantityUnits, supportedSchemas, supportedTypes,
} from './import-service.mjs';
import { BULK_LIMITS } from './bulk-csv.mjs';

export const CHANGE_KINDS = Object.freeze(['design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification']);
const DIFFERENCES_KEPT = 500;
const ID_MAX = 128;
const RECYCLED_BASES = ['declared', 'computed_from_bom'];

const fail = (code, message, status = 422, extra = {}) => Object.assign(new Error(message), { code, status, ...extra });

// ---- small helpers ----------------------------------------------------------------------------------------------------------

const isId = (value) => typeof value === 'string' && value.length >= 1 && value.length <= ID_MAX && !/\p{Cc}/u.test(value);
const isText = (value, max = 300) => typeof value === 'string' && value.trim().length >= 1 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const hasKey = (item, key) => item !== null && typeof item === 'object' && item[key] !== undefined;
const snakeToCamel = (name) => name.replace(/_([a-z])/gu, (_, letter) => letter.toUpperCase());

function normalise(value, numeric) {
  if (value === null || value === undefined) return null;
  return numeric ? Number(value) : value;
}
const same = (left, right) => (left === null && right === null) || left === right;

function number6(value) {
  return Number(Number(value).toFixed(6));
}

// ---- payload shape ---------------------------------------------------------------------------------------------------------

// A payload read from the older CSV format states every cell; an empty one arrives as `null` or `''`. In the update mode an
// empty cell means "not stated", so those keys are removed before anything is compared.
function dropEmptyCells(payload) {
  for (const row of Array.isArray(payload?.packaging) ? payload.packaging : []) {
    if (row === null || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) if (row[key] === null || row[key] === '') delete row[key];
  }
  return payload;
}

function readShape(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw fail('MASTER_DATA_PAYLOAD_INVALID', 'The payload must be an object.');
  const lists = {};
  for (const key of ['suppliers', 'materials', 'components', 'packaging']) {
    const list = payload[key] ?? [];
    if (!Array.isArray(list)) throw fail('MASTER_DATA_PAYLOAD_INVALID', `Field "${key}" must be a list.`);
    if (list.length > BULK_LIMITS.maxRows) throw fail('MASTER_DATA_TOO_MANY_ROWS', `Field "${key}" has more than ${BULK_LIMITS.maxRows} rows.`, 413);
    lists[key] = list;
  }
  // R2-08: the row limit also counts what a row carries inside it (bill of materials lines, and any list nested in a row), and it
  // is checked here, before the validation that is costly in the number of lines.
  let nested = 0;
  for (const list of Object.values(lists)) {
    for (const row of list) {
      if (row === null || typeof row !== 'object') continue;
      for (const value of Object.values(row)) {
        if (Array.isArray(value)) nested += value.length;
        else if (value !== null && typeof value === 'object') for (const inner of Object.values(value)) if (Array.isArray(inner)) nested += inner.length;
      }
      if (nested > BULK_LIMITS.maxRows) throw fail('MASTER_DATA_TOO_MANY_ROWS', `The records carry more than ${BULK_LIMITS.maxRows} nested lines (bill of materials lines) in total.`, 413);
    }
  }
  if (payload.schemaVersion !== undefined && !supportedSchemas.has(payload.schemaVersion)) {
    throw fail('SCHEMA_VERSION_UNSUPPORTED', 'Field "schemaVersion" is not supported.', 422, { rowErrors: [{ entity: 'payload', field: 'schemaVersion', code: 'SCHEMA_VERSION_UNSUPPORTED' }] });
  }
  if (!lists.suppliers.length && !lists.materials.length && !lists.components.length && !lists.packaging.length) throw fail('MASTER_DATA_PAYLOAD_EMPTY', 'The payload carries no record.');
  return lists;
}

// ---- validation (pure) ------------------------------------------------------------------------------------------------------

const CATALOG_SPECS = Object.freeze({
  suppliers: Object.freeze({
    table: 'suppliers', label: 'supplier',
    fields: Object.freeze({ name: { col: 'name' } }),
    conformityRelevant: Object.freeze([]),
  }),
  materials: Object.freeze({
    table: 'materials', label: 'material',
    fields: Object.freeze({
      name: { col: 'name' }, family: { col: 'family' }, recycledContentPct: { col: 'recycled_content_pct', numeric: true },
      polymerCode: { col: 'polymer_code' }, isPlastic: { col: 'is_plastic' },
    }),
    conformityRelevant: Object.freeze(['family', 'recycledContentPct', 'polymerCode', 'isPlastic']),
  }),
  components: Object.freeze({
    table: 'components', label: 'component',
    fields: Object.freeze({
      name: { col: 'name' }, materialId: { col: 'material_id' }, supplierId: { col: 'supplier_id' },
      massG: { col: 'mass_g', numeric: true }, recycledContentPct: { col: 'recycled_content_pct', numeric: true },
    }),
    conformityRelevant: Object.freeze(['materialId', 'supplierId', 'massG', 'recycledContentPct']),
  }),
});

const percent = (value) => value === null || (Number.isFinite(Number(value)) && typeof value !== 'boolean' && value !== '' && Number(value) >= 0 && Number(value) <= 100);

// `legacyFieldsRequired` is true for the import contract of version 1 (a new packaging states its type and its country) and false
// for the 2.0.0 import, which refuses those names before this function is reached and states the level, the reusability and
// the markets instead (`import-legacy-fields.mjs`).
function validatePayload(lists, known, { legacyFieldsRequired = true } = {}) {
  const errors = [];
  const add = (entity, index, item, field, code, object = item) => errors.push({ entity, index, id: isId(item?.id) ? item.id : null, field, code, object });

  const ids = { suppliers: new Set(known.suppliers), materials: new Set(known.materials), components: new Set(known.components) };
  for (const key of ['suppliers', 'materials', 'components']) {
    const seen = new Set();
    lists[key].forEach((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) { add(key, index, {}, null, 'MASTER_DATA_ROW_INVALID'); return; }
      if (!isId(item.id)) { add(key, index, item, 'id', `${CATALOG_SPECS[key].label.toUpperCase()}_ID_REQUIRED`); return; }
      if (seen.has(item.id)) add(key, index, item, 'id', `${CATALOG_SPECS[key].label.toUpperCase()}_ID_DUPLICATE`);
      seen.add(item.id);
      ids[key].add(item.id);
    });
  }

  const creating = (key, item) => !known[`stored_${key}`]?.has(item.id);
  lists.suppliers.forEach((item, index) => {
    if (!isId(item?.id)) return;
    if (hasKey(item, 'name') ? !isText(item.name) : creating('suppliers', item)) add('suppliers', index, item, 'name', 'SUPPLIER_INVALID');
  });
  lists.materials.forEach((item, index) => {
    if (!isId(item?.id)) return;
    const isNew = creating('materials', item);
    if (hasKey(item, 'name') ? !isText(item.name) : isNew) add('materials', index, item, 'name', 'MATERIAL_INVALID');
    if (hasKey(item, 'family') ? !isText(item.family, 100) : isNew) add('materials', index, item, 'family', 'MATERIAL_INVALID');
    if (hasKey(item, 'isPlastic') && item.isPlastic !== null && typeof item.isPlastic !== 'boolean') add('materials', index, item, 'isPlastic', 'MATERIAL_IS_PLASTIC_INVALID');
    if (hasKey(item, 'recycledContentPct') && !percent(item.recycledContentPct)) add('materials', index, item, 'recycledContentPct', 'RECYCLED_CONTENT_INVALID');
    if (hasKey(item, 'polymerCode') && item.polymerCode !== null && !isText(item.polymerCode, 64)) add('materials', index, item, 'polymerCode', 'MATERIAL_INVALID');
  });
  lists.components.forEach((item, index) => {
    if (!isId(item?.id)) return;
    const isNew = creating('components', item);
    if (hasKey(item, 'name') ? !isText(item.name) : isNew) add('components', index, item, 'name', 'COMPONENT_MASS_INVALID');
    if (hasKey(item, 'massG') ? !(Number.isFinite(Number(item.massG)) && Number(item.massG) > 0 && Number(item.massG) < 1e8 && typeof item.massG !== 'boolean') : isNew) add('components', index, item, 'massG', 'COMPONENT_MASS_INVALID');
    if (hasKey(item, 'materialId') ? !ids.materials.has(item.materialId) : isNew) add('components', index, item, 'materialId', 'COMPONENT_MATERIAL_UNKNOWN');
    if (hasKey(item, 'supplierId') ? !ids.suppliers.has(item.supplierId) : isNew) add('components', index, item, 'supplierId', 'COMPONENT_SUPPLIER_UNKNOWN');
    if (hasKey(item, 'recycledContentPct') && !percent(item.recycledContentPct)) add('components', index, item, 'recycledContentPct', 'COMPONENT_RECYCLED_CONTENT_INVALID');
  });

  const packagingIds = new Set(known.packaging);
  const seenPackaging = new Set();
  lists.packaging.forEach((row) => { if (isId(row?.id)) packagingIds.add(row.id); });
  lists.packaging.forEach((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) { add('packaging', index, {}, null, 'MASTER_DATA_ROW_INVALID'); return; }
    if (!isId(row.id)) { add('packaging', index, row, 'id', 'PACKAGING_ID_REQUIRED'); return; }
    if (seenPackaging.has(row.id)) add('packaging', index, row, 'id', 'PACKAGING_ID_DUPLICATE');
    seenPackaging.add(row.id);
    const isNew = !known.stored_packaging.has(row.id);
    const need = (field, ok) => { if (hasKey(row, field) ? !ok(row[field]) : isNew) add('packaging', index, row, field, FIELD_CODE[field]); };
    need('name', (value) => isText(value));
    if (legacyFieldsRequired) {
      need('packagingType', (value) => supportedTypes.has(value));
      need('country', (value) => /^[A-Z]{2}$/u.test(value ?? ''));
    }
    need('supplierId', (value) => ids.suppliers.has(value));
    if (hasKey(row, 'recycledContentPct') && !percent(row.recycledContentPct)) add('packaging', index, row, 'recycledContentPct', 'RECYCLED_CONTENT_INVALID');
    if (hasKey(row, 'recycledContentBasis') && row.recycledContentBasis !== null && !RECYCLED_BASES.includes(row.recycledContentBasis)) add('packaging', index, row, 'recycledContentBasis', 'RECYCLED_CONTENT_BASIS_INVALID');
    if ((hasKey(row, 'mass') || hasKey(row, 'massG')) && packagingMass(row) === 'invalid') add('packaging', index, row, 'mass', 'PACKAGING_MASS_INVALID');
    if ((hasKey(row, 'volume') || hasKey(row, 'volumeCm3')) && packagingVolume(row) === 'invalid') add('packaging', index, row, 'volume', 'PACKAGING_VOLUME_INVALID');
    if (hasKey(row, 'contentVolumeCm3') && optionalNonNegative(row.contentVolumeCm3) === 'invalid') add('packaging', index, row, 'contentVolumeCm3', 'PACKAGING_CONTENT_VOLUME_INVALID');
    for (const dimension of ['lengthMm', 'widthMm', 'heightMm']) {
      if (hasKey(row, dimension) && optionalPositive(row[dimension]) === 'invalid') add('packaging', index, row, dimension, 'PACKAGING_DIMENSION_INVALID');
    }
    if (hasKey(row, 'packagingLevel') && row.packagingLevel !== null && !supportedPackagingLevels.has(row.packagingLevel)) add('packaging', index, row, 'packagingLevel', 'PACKAGING_LEVEL_INVALID');
    if (hasKey(row, 'reusable') && row.reusable !== null && typeof row.reusable !== 'boolean') add('packaging', index, row, 'reusable', 'PACKAGING_REUSABLE_INVALID');
    if (hasKey(row, 'foodContact') && row.foodContact !== null && typeof row.foodContact !== 'boolean') add('packaging', index, row, 'foodContact', 'PACKAGING_FOOD_CONTACT_INVALID');
    if (hasKey(row, 'contactSensitivity') && row.contactSensitivity !== null && !isText(row.contactSensitivity, 100)) add('packaging', index, row, 'contactSensitivity', 'PACKAGING_CONTACT_SENSITIVITY_INVALID');
    if (hasKey(row, 'composition')) {
      if (!Array.isArray(row.composition)) add('packaging', index, row, 'composition', 'COMPOSITION_INVALID');
      else {
        const children = new Set();
        for (const entry of row.composition) {
          if (!entry?.packagingId || !packagingIds.has(entry.packagingId)) add('packaging', index, row, 'composition', 'COMPOSITION_CHILD_UNKNOWN');
          if (!Number.isInteger(Number(entry?.quantity)) || Number(entry?.quantity) <= 0 || Number(entry?.quantity) > 1_000_000) add('packaging', index, row, 'composition', 'COMPOSITION_QUANTITY_INVALID');
          if (entry?.packagingId === row.id) add('packaging', index, row, 'composition', 'COMPOSITION_SELF_REFERENCE');
          if (children.has(entry?.packagingId)) add('packaging', index, row, 'composition', 'COMPOSITION_CHILD_DUPLICATE');
          children.add(entry?.packagingId);
        }
      }
    }
    if (!hasKey(row, 'bom')) {
      if (isNew) add('packaging', index, row, 'bom', 'BOM_INVALID');
      return;
    }
    const bom = row.bom;
    if (!isId(bom?.id) || !Number.isInteger(Number(bom?.version)) || Number(bom?.version) < 1 || !Array.isArray(bom?.lines) || !bom.lines.length) { add('packaging', index, row, 'bom', 'BOM_INVALID', bom ?? row); return; }
    const components = new Set();
    for (const line of bom.lines) {
      if (!ids.components.has(line?.componentId)) add('packaging', index, row, 'bom.lines.componentId', 'BOM_COMPONENT_UNKNOWN', line ?? bom);
      else if (components.has(line.componentId)) add('packaging', index, row, 'bom.lines.componentId', 'BOM_LINE_DUPLICATE', line);
      components.add(line?.componentId);
      if (!line || !isStorableBomQuantity(line)) add('packaging', index, row, 'bom.lines.quantity', 'BOM_QUANTITY_INVALID', line ?? bom);
      if (!supportedQuantityUnits.has(line?.unit)) add('packaging', index, row, 'bom.lines.unit', 'BOM_UNIT_INVALID', line ?? bom);
    }
  });
  return errors;
}

const FIELD_CODE = Object.freeze({
  name: 'PACKAGING_NAME_REQUIRED', packagingType: 'PACKAGING_TYPE_INVALID', country: 'COUNTRY_INVALID', supplierId: 'SUPPLIER_UNKNOWN',
});

const FIELD_COLUMN = Object.freeze({
  mass: 'massValue', volume: 'volumeValue', bom: 'bomId', 'bom.lines.componentId': 'componentId', 'bom.lines.quantity': 'quantity', 'bom.lines.unit': 'unit',
});

function describeErrors(errors, sources) {
  return errors.map((error) => {
    const source = sources && error.object && typeof error.object === 'object' ? sources.get(error.object) ?? sources.get(error.object?.bom ?? error.object) : null;
    return {
      file: source?.file ?? null,
      row: source?.line ?? (source ? null : error.index + 1),
      column: source ? (error.field === null ? null : (FIELD_COLUMN[error.field] ?? error.field)) : null,
      path: source ? null : `${error.entity}[${error.index}]${error.field ? `.${error.field}` : ''}`,
      entity: error.entity, id: error.id, field: error.field, code: error.code,
    };
  });
}

// ---- reading what is stored ------------------------------------------------------------------------------------------------

async function loadStored(client, tenantId) {
  const [suppliers, materials, components, packaging] = await Promise.all([
    client.query('SELECT id FROM suppliers WHERE tenant_id = $1', [tenantId]),
    client.query('SELECT id FROM materials WHERE tenant_id = $1', [tenantId]),
    client.query('SELECT id FROM components WHERE tenant_id = $1', [tenantId]),
    client.query('SELECT id FROM packaging WHERE tenant_id = $1', [tenantId]),
  ]);
  const set = (result) => new Set(result.rows.map((row) => row.id));
  const stored = { suppliers: set(suppliers), materials: set(materials), components: set(components), packaging: set(packaging) };
  return stored;
}

const PACKAGING_COLUMNS = Object.freeze([
  'name', 'packaging_type', 'country', 'supplier_id', 'recycled_content_pct', 'recycled_content_basis', 'mass_g', 'mass_source_unit',
  'packaging_level', 'reusable', 'volume_cm3', 'volume_source_unit', 'content_volume_cm3', 'content_volume_basis', 'length_mm', 'width_mm',
  'height_mm', 'contact_sensitivity', 'food_contact',
]);
const NUMERIC_PACKAGING = new Set(['recycled_content_pct', 'mass_g', 'volume_cm3', 'content_volume_cm3', 'length_mm', 'width_mm', 'height_mm']);

// The columns a packaging row states, as stored. Absent keys are not stated (left alone); `null` states "clear".
function statedPackagingColumns(row, stored) {
  const out = {};
  if (hasKey(row, 'name')) out.name = row.name;
  if (hasKey(row, 'packagingType')) out.packaging_type = row.packagingType;
  if (hasKey(row, 'country')) out.country = row.country;
  if (hasKey(row, 'supplierId')) out.supplier_id = row.supplierId;
  if (row.recycledContentPct !== undefined) {
    out.recycled_content_pct = row.recycledContentPct === null ? null : Number(row.recycledContentPct);
    if (row.recycledContentBasis === undefined) {
      // A figure typed by a person is `declared`, as on creation; a cleared figure has no basis.
      if (out.recycled_content_pct === null) out.recycled_content_basis = null;
      else if (!stored || normalise(stored.recycled_content_pct, true) !== out.recycled_content_pct || stored.recycled_content_basis === null) out.recycled_content_basis = 'declared';
    }
  }
  if (row.recycledContentBasis !== undefined) out.recycled_content_basis = row.recycledContentBasis;
  if (row.mass !== undefined || row.massG !== undefined) {
    const mass = packagingMass(row);
    out.mass_g = mass ? number6(mass.grams) : null;
    out.mass_source_unit = mass ? mass.sourceUnit : null;
  }
  if (row.volume !== undefined || row.volumeCm3 !== undefined) {
    const volume = packagingVolume(row);
    out.volume_cm3 = volume ? number6(volume.cm3) : null;
    out.volume_source_unit = volume ? volume.sourceUnit : null;
  }
  if (row.contentVolumeCm3 !== undefined) {
    const content = optionalNonNegative(row.contentVolumeCm3);
    out.content_volume_cm3 = content;
    out.content_volume_basis = content === null ? null : 'declared';
  }
  if (row.lengthMm !== undefined) out.length_mm = optionalPositive(row.lengthMm);
  if (row.widthMm !== undefined) out.width_mm = optionalPositive(row.widthMm);
  if (row.heightMm !== undefined) out.height_mm = optionalPositive(row.heightMm);
  if (row.packagingLevel !== undefined) out.packaging_level = row.packagingLevel;
  if (row.reusable !== undefined) out.reusable = row.reusable;
  if (row.contactSensitivity !== undefined) out.contact_sensitivity = row.contactSensitivity;
  if (row.foodContact !== undefined) out.food_contact = row.foodContact;
  return out;
}

// The differences between the stored row and the stated columns. A unit the person wrote differently for the same figure
// (0.05 kg for 50 g) is not a change.
function packagingDifferences(stated, stored) {
  const fields = [];
  const effective = { ...stated };
  if ('mass_g' in effective && same(normalise(stored.mass_g, true), effective.mass_g)) delete effective.mass_source_unit;
  if ('volume_cm3' in effective && same(normalise(stored.volume_cm3, true), effective.volume_cm3)) delete effective.volume_source_unit;
  const columns = [];
  for (const [column, after] of Object.entries(effective)) {
    const before = normalise(stored[column], NUMERIC_PACKAGING.has(column));
    if (same(before, after)) continue;
    columns.push([column, after]);
    fields.push({ field: snakeToCamel(column), before, after });
  }
  // `food_contact` cleared takes its basis with it: the table refuses a basis without a value.
  if (columns.some(([column, after]) => column === 'food_contact' && after === null) && stored.food_contact_basis !== null) columns.push(['food_contact_basis', null]);
  return { fields, columns };
}

async function loadPackagingState(client, tenantId, packagingIds) {
  const rows = (await client.query('SELECT * FROM packaging WHERE tenant_id = $1 AND id = ANY($2::text[])', [tenantId, packagingIds])).rows;
  return new Map(rows.map((row) => [row.id, row]));
}

async function loadBomState(client, tenantId, packagingIds, bomIds) {
  const boms = (await client.query(
    'SELECT id, packaging_id, version, status FROM boms WHERE tenant_id = $1 AND (packaging_id = ANY($2::text[]) OR id = ANY($3::text[]))',
    [tenantId, packagingIds, bomIds],
  )).rows;
  const lines = boms.length ? (await client.query(
    'SELECT bom_id, component_id, quantity, quantity_unit, quantity_base, quantity_kind FROM bom_lines WHERE tenant_id = $1 AND bom_id = ANY($2::text[])',
    [tenantId, boms.map((bom) => bom.id)],
  )).rows : [];
  const linesByBom = new Map();
  for (const line of lines) {
    if (!linesByBom.has(line.bom_id)) linesByBom.set(line.bom_id, new Map());
    linesByBom.get(line.bom_id).set(line.component_id, { base: number6(line.quantity_base ?? line.quantity), kind: line.quantity_kind ?? 'count', quantity: Number(line.quantity), unit: line.quantity_unit });
  }
  return { boms, linesByBom };
}

function desiredLines(bom) {
  const map = new Map();
  for (const line of bom.lines) {
    const normalised = normaliseQuantity(line.quantity, line.unit);
    map.set(line.componentId, { base: number6(normalised.base), kind: normalised.kind, quantity: Number(line.quantity), unit: normalised.unit, normalised });
  }
  return map;
}

function lineDifferences(before, after) {
  const changes = [];
  for (const [componentId, line] of after) {
    const old = before.get(componentId);
    if (!old) changes.push({ componentId, change: 'added', before: null, after: { quantity: line.quantity, unit: line.unit } });
    else if (old.base !== line.base || old.kind !== line.kind) changes.push({ componentId, change: 'changed', before: { quantity: old.quantity, unit: old.unit }, after: { quantity: line.quantity, unit: line.unit } });
  }
  for (const [componentId, old] of before) if (!after.has(componentId)) changes.push({ componentId, change: 'removed', before: { quantity: old.quantity, unit: old.unit }, after: null });
  return changes;
}

// ---- decisions -------------------------------------------------------------------------------------------------------------

export function parseDecisions(value) {
  if (value === undefined || value === null) return new Map();
  if (typeof value !== 'object' || Array.isArray(value)) throw fail('MASTER_DATA_DECISION_INVALID', 'Field "decisions" must be an object keyed by packaging identifier.');
  const parsed = new Map();
  for (const [key, entry] of Object.entries(value)) {
    const where = (key.length > 60 ? `${key.slice(0, 60)}...` : key).replace(/[^\x20-\x7e]/gu, '?');
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw fail('MASTER_DATA_DECISION_INVALID', `The decision for "${where}" must be an object.`);
    if (typeof entry.conformityMayBeAffected !== 'boolean') throw fail('MASTER_DATA_DECISION_INVALID', `The decision for "${where}" needs conformityMayBeAffected as true or false; the product does not decide it.`);
    if (typeof entry.reassessmentRequired !== 'boolean') throw fail('MASTER_DATA_DECISION_INVALID', `The decision for "${where}" needs reassessmentRequired as true or false.`);
    if (entry.conformityMayBeAffected && !entry.reassessmentRequired) throw fail('MASTER_DATA_DECISION_INVALID', `The decision for "${where}" cannot find that conformity may be affected and require no re-assessment (Article 15(4)).`);
    if (entry.changeKind !== undefined && !CHANGE_KINDS.includes(entry.changeKind)) throw fail('MASTER_DATA_DECISION_INVALID', `The decision for "${where}" has an unknown changeKind.`);
    if (entry.note !== undefined && (typeof entry.note !== 'string' || entry.note.length > 1000)) throw fail('MASTER_DATA_DECISION_INVALID', `The note of the decision for "${where}" must be text of up to 1000 characters.`);
    if (entry.changedAt !== undefined && (typeof entry.changedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(entry.changedAt) || Number.isNaN(Date.parse(entry.changedAt)) || entry.changedAt < '2000-01-01' || entry.changedAt > '2100-12-31')) {
      throw fail('MASTER_DATA_DECISION_INVALID', `The changedAt of the decision for "${where}" must be a date (YYYY-MM-DD).`);
    }
    parsed.set(key, { conformityMayBeAffected: entry.conformityMayBeAffected, reassessmentRequired: entry.reassessmentRequired, changeKind: entry.changeKind ?? null, note: entry.note?.trim() || null, changedAt: entry.changedAt ?? null });
  }
  return parsed;
}

// ---- the plan (reads only) -------------------------------------------------------------------------------------------------

async function buildPlan(client, tenantId, lists) {
  const plan = { catalog: { suppliers: [], materials: [], components: [] }, packaging: [], boms: [], affected: new Map(), unchanged: { suppliers: 0, materials: 0, components: 0, packaging: 0, boms: 0 }, errors: [] };
  const reason = (packagingId, text) => { if (!plan.affected.has(packagingId)) plan.affected.set(packagingId, new Set()); plan.affected.get(packagingId).add(text); };

  // Suppliers, materials, components.
  const changedComponents = new Set();
  const changedMaterials = new Set();
  for (const key of ['suppliers', 'materials', 'components']) {
    const spec = CATALOG_SPECS[key];
    const items = lists[key];
    const storedRows = items.length ? new Map((await client.query(`SELECT * FROM ${spec.table} WHERE tenant_id = $1 AND id = ANY($2::text[])`, [tenantId, items.map((item) => item.id)])).rows.map((row) => [row.id, row])) : new Map();
    for (const item of items) {
      const row = storedRows.get(item.id);
      const values = {};
      for (const [field, definition] of Object.entries(spec.fields)) if (item[field] !== undefined) values[field] = normalise(item[field], definition.numeric);
      if (!row) { plan.catalog[key].push({ action: 'create', id: item.id, values, fields: [] }); continue; }
      const fields = [];
      const columns = [];
      for (const [field, after] of Object.entries(values)) {
        const definition = spec.fields[field];
        const before = normalise(row[definition.col], definition.numeric);
        if (same(before, after)) continue;
        fields.push({ field, before, after });
        columns.push([definition.col, after]);
      }
      if (!fields.length) { plan.unchanged[key] += 1; continue; }
      plan.catalog[key].push({ action: 'update', id: item.id, values, fields, columns });
      if (fields.some((entry) => spec.conformityRelevant.includes(entry.field))) (key === 'materials' ? changedMaterials : changedComponents).add(item.id);
    }
  }

  // Packaging rows and bills of materials.
  const rows = lists.packaging;
  const packagingIds = rows.map((row) => row.id);
  const bomIds = rows.map((row) => row.bom?.id).filter(isId);
  const state = await loadPackagingState(client, tenantId, packagingIds);
  const { boms, linesByBom } = await loadBomState(client, tenantId, packagingIds, bomIds);
  const composition = rows.some((row) => Array.isArray(row.composition))
    ? (await client.query('SELECT parent_packaging_id, child_packaging_id, quantity FROM packaging_composition WHERE tenant_id = $1 AND parent_packaging_id = ANY($2::text[])', [tenantId, packagingIds])).rows
    : [];

  rows.forEach((row, index) => {
    const storedRow = state.get(row.id);
    const stated = statedPackagingColumns(row, storedRow);
    let entry;
    if (!storedRow) {
      entry = { action: 'create', id: row.id, index, row, columns: Object.entries(stated), fields: [] };
    } else {
      const { fields, columns } = packagingDifferences(stated, storedRow);
      entry = { action: fields.length ? 'update' : 'unchanged', id: row.id, index, row, fields, columns };
    }
    // Composition: edges stated and different from what is stored.
    if (Array.isArray(row.composition)) {
      const edges = composition.filter((edge) => edge.parent_packaging_id === row.id);
      const before = {};
      const after = {};
      entry.edges = [];
      for (const edge of row.composition) {
        const existing = edges.find((candidate) => candidate.child_packaging_id === edge.packagingId);
        if (existing && Number(existing.quantity) === Number(edge.quantity)) continue;
        before[edge.packagingId] = existing ? Number(existing.quantity) : null;
        after[edge.packagingId] = Number(edge.quantity);
        entry.edges.push({ packagingId: edge.packagingId, quantity: Number(edge.quantity) });
      }
      if (entry.edges.length) {
        entry.fields.push({ field: 'composition', before, after });
        if (entry.action === 'unchanged') entry.action = 'update';
      }
    }
    if (entry.action === 'unchanged') plan.unchanged.packaging += 1;
    else {
      plan.packaging.push(entry);
      if (entry.action === 'update') reason(row.id, entry.fields.length === 1 && entry.fields[0].field === 'composition' ? 'composition' : 'packaging');
    }

    // The bill of materials.
    if (!row.bom) return;
    const own = boms.filter((bom) => bom.packaging_id === row.id);
    const approved = own.filter((bom) => bom.status === 'approved');
    const latest = approved.reduce((best, bom) => (best === null || bom.version > best.version ? bom : best), null);
    const wanted = desiredLines(row.bom);
    const version = Number(row.bom.version);
    const byId = boms.find((bom) => bom.id === row.bom.id);
    const refuse = (code) => plan.errors.push({ entity: 'packaging', index, id: row.id, field: 'bom', code, object: row.bom });
    if (latest && same(latest.version, version) && latest.id === row.bom.id) {
      const differences = lineDifferences(linesByBom.get(latest.id) ?? new Map(), wanted);
      if (differences.length) refuse('MASTER_DATA_BOM_VERSION_EXISTS');
      else plan.unchanged.boms += 1;
      return;
    }
    if (latest && !differencesExist(linesByBom.get(latest.id) ?? new Map(), wanted) && !byId) {
      // Same lines under a different version number or identifier: nothing changed, so no new version.
      plan.unchanged.boms += 1;
      return;
    }
    if (byId) { refuse('MASTER_DATA_BOM_ID_EXISTS'); return; }
    if (own.some((bom) => bom.version === version)) { refuse('MASTER_DATA_BOM_VERSION_EXISTS'); return; }
    if (latest && version < latest.version) { refuse('MASTER_DATA_BOM_VERSION_NOT_NEWER'); return; }
    plan.boms.push({
      action: latest ? 'new_version' : 'create', packagingId: row.id, index, bomId: row.bom.id, version, previousBomId: latest?.id ?? null, previousVersion: latest?.version ?? null,
      lines: wanted, lineChanges: latest ? lineDifferences(linesByBom.get(latest.id) ?? new Map(), wanted) : [], supersedes: approved.filter((bom) => bom.version < version).map((bom) => bom.id),
      existingPackaging: Boolean(storedRow),
    });
    if (storedRow) reason(row.id, 'bom');
  });

  // Packagings made of a component or a material that changed in a way that matters for conformity.
  if (changedComponents.size || changedMaterials.size) {
    const found = await client.query(
      `SELECT DISTINCT b.packaging_id, c.id AS component_id, c.material_id
         FROM boms b
         JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
         JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
        WHERE b.tenant_id = $1 AND b.status = 'approved'
          AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')
          AND (c.id = ANY($2::text[]) OR c.material_id = ANY($3::text[]))`,
      [tenantId, [...changedComponents], [...changedMaterials]],
    );
    for (const row of found.rows) {
      if (changedComponents.has(row.component_id)) reason(row.packaging_id, `component:${row.component_id}`);
      if (changedMaterials.has(row.material_id)) reason(row.packaging_id, `material:${row.material_id}`);
    }
  }
  return plan;
}

function differencesExist(before, wanted) {
  return lineDifferences(before, wanted).length > 0;
}

// ---- the request -----------------------------------------------------------------------------------------------------------

function renderChanged(plan) {
  const out = [];
  for (const key of ['suppliers', 'materials', 'components']) {
    for (const item of plan.catalog[key]) out.push({ entity: CATALOG_SPECS[key].label, id: item.id, action: item.action, fields: item.fields });
  }
  for (const item of plan.packaging) out.push({ entity: 'packaging', id: item.id, action: item.action, fields: item.fields });
  for (const item of plan.boms) {
    out.push({ entity: 'bill_of_materials', id: item.bomId, packagingId: item.packagingId, action: item.action, version: item.version, previousVersion: item.previousVersion, previousBomId: item.previousBomId, lineChanges: item.lineChanges });
  }
  return out;
}

function counts(plan) {
  const created = { suppliers: 0, materials: 0, components: 0, packaging: 0, boms: plan.boms.length };
  const updated = { suppliers: 0, materials: 0, components: 0, packaging: 0 };
  for (const key of ['suppliers', 'materials', 'components']) for (const item of plan.catalog[key]) (item.action === 'create' ? created : updated)[key] += 1;
  for (const item of plan.packaging) (item.action === 'create' ? created : updated).packaging += 1;
  return { created, updated, unchanged: plan.unchanged, bomVersionsCreated: plan.boms.filter((bom) => bom.action === 'new_version').length };
}

function changeDescription(packagingId, plan, reasons, decision, importId) {
  const parts = [];
  const own = plan.packaging.find((item) => item.id === packagingId && item.action === 'update');
  if (own) parts.push(`fields: ${own.fields.map((entry) => `${entry.field} ${JSON.stringify(entry.before)} -> ${JSON.stringify(entry.after)}`).join('; ')}`);
  const bom = plan.boms.find((item) => item.packagingId === packagingId && item.action !== 'create');
  if (bom) parts.push(`bill of materials: version ${bom.previousVersion} -> ${bom.version}`);
  for (const text of reasons) if (text.startsWith('component:') || text.startsWith('material:')) parts.push(text.replace(':', ' '));
  const head = `Master data update (import ${importId}). ${parts.join('. ')}`;
  const full = decision.note ? `${head}. Note: ${decision.note}` : head;
  return full.length > 4000 ? `${full.slice(0, 3997)}...` : full;
}

/**
 * @param pool       the request-serving pool
 * @param identity   the authenticated identity (`tenantId`, `actorId`)
 * @param options    payload (import contract), fromCsv (older CSV format: empty cell = not stated), sources (WeakMap from
 *                   `readMasterDataCsv`), checksum (hex SHA-256 of the request), idempotencyKey, decisions, dryRun, now,
 *                   legacyFieldsRequired (default true; false for the 2.0.0 import, see `validatePayload`)
 */
export async function executeMasterDataImport(pool, identity, { payload, fromCsv = false, sources = null, checksum, idempotencyKey = null, decisions = null, dryRun = false, now = new Date(), legacyFieldsRequired = true }) {
  if (!dryRun && (!idempotencyKey || idempotencyKey.length > 128)) throw fail('IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key is required.', 400);
  if (typeof checksum !== 'string' || !/^[0-9a-f]{64}$/u.test(checksum)) throw fail('MASTER_DATA_PAYLOAD_INVALID', 'The request has no checksum.', 500);
  const decided = parseDecisions(decisions);
  const lists = readShape(fromCsv ? dropEmptyCells(payload) : payload);

  return withTenantTransaction(pool, identity, async (client) => {
    const { tenantId } = identity;
    if (!dryRun) {
      const prior = await client.query('SELECT checksum, summary FROM master_data_import_runs WHERE tenant_id = $1 AND idempotency_key = $2', [tenantId, idempotencyKey]);
      if (prior.rowCount) {
        if (prior.rows[0].checksum !== checksum) throw fail('IDEMPOTENCY_CONFLICT', 'Idempotency key content conflict.', 409);
        return { ...prior.rows[0].summary, replayed: true };
      }
    }

    const stored = await loadStored(client, tenantId);
    const known = { suppliers: stored.suppliers, materials: stored.materials, components: stored.components, packaging: stored.packaging,
      stored_suppliers: stored.suppliers, stored_materials: stored.materials, stored_components: stored.components, stored_packaging: stored.packaging };
    const invalid = validatePayload(lists, known, { legacyFieldsRequired });
    if (invalid.length) throw fail('MASTER_DATA_VALIDATION_FAILED', 'The data is not valid.', 422, { rowErrors: describeErrors(invalid, sources), rowErrorsTotal: invalid.length });

    const plan = await buildPlan(client, tenantId, lists);
    if (plan.errors.length) throw fail('MASTER_DATA_VALIDATION_FAILED', 'The data is not valid.', 422, { rowErrors: describeErrors(plan.errors, sources), rowErrorsTotal: plan.errors.length });

    // Which changed packagings still lack the person's decision.
    const needed = [...plan.affected.keys()].filter((id) => stored.packaging.has(id)).sort();
    const decisionFor = (id) => decided.get(id) ?? decided.get('*') ?? null;
    const missing = needed.filter((id) => decisionFor(id) === null);
    const differences = renderChanged(plan);
    const summaryBase = {
      mode: 'update', counts: counts(plan),
      differences: differences.slice(0, DIFFERENCES_KEPT), differencesTruncated: differences.length > DIFFERENCES_KEPT, differencesTotal: differences.length,
      decisionsRequired: missing,
      packagingNeedingDecision: needed.map((id) => ({ packagingId: id, reasons: [...plan.affected.get(id)].sort() })),
      unusedDecisions: [...decided.keys()].filter((key) => key !== '*' && !plan.affected.has(key)),
    };
    if (dryRun) return { ...summaryBase, id: null, status: 'dry_run', dryRun: true, replayed: false };
    if (missing.length) {
      throw fail('MASTER_DATA_DECISION_REQUIRED', 'A decision on whether conformity could be affected (Article 15(4)) is needed for every changed packaging.', 422, { missingDecisions: missing, packagingNeedingDecision: summaryBase.packagingNeedingDecision });
    }

    const importId = randomUUID();
    const today = now.toISOString().slice(0, 10);
    const touched = new Set();

    // 1. Catalogue (suppliers, materials, components), in the order of their references.
    for (const item of plan.catalog.suppliers) {
      if (item.action === 'create') await client.query('INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,$2,$3)', [tenantId, item.id, item.values.name]);
      else await updateById(client, 'suppliers', tenantId, item.id, item.columns);
    }
    for (const item of plan.catalog.materials) {
      if (item.action === 'create') {
        await client.query('INSERT INTO materials (tenant_id,id,name,family,recycled_content_pct,polymer_code,is_plastic) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [tenantId, item.id, item.values.name, item.values.family, item.values.recycledContentPct ?? null, item.values.polymerCode ?? null, typeof item.values.isPlastic === 'boolean' ? item.values.isPlastic : null]);
      } else await updateById(client, 'materials', tenantId, item.id, item.columns);
    }
    for (const item of plan.catalog.components) {
      if (item.action === 'create') {
        await client.query('INSERT INTO components (tenant_id,id,name,material_id,supplier_id,mass_g,recycled_content_pct) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [tenantId, item.id, item.values.name, item.values.materialId, item.values.supplierId, item.values.massG, item.values.recycledContentPct ?? null]);
      } else await updateById(client, 'components', tenantId, item.id, item.columns);
    }

    // 2. Packaging records.
    for (const item of plan.packaging) {
      touched.add(item.id);
      if (item.action === 'create') {
        const columns = item.columns.filter(([, value]) => value !== undefined);
        const names = columns.map(([column]) => column);
        await client.query(
          `INSERT INTO packaging (tenant_id,id,${names.join(',')}) VALUES ($1,$2,${names.map((_, position) => `$${position + 3}`).join(',')})`,
          [tenantId, item.id, ...columns.map(([, value]) => value)],
        );
      } else if (item.columns.length) {
        await updateById(client, 'packaging', tenantId, item.id, item.columns, ', updated_at = now()');
      }
    }

    // 3. Bills of materials: a new version, the old one superseded, lines inserted once.
    for (const bom of plan.boms) {
      touched.add(bom.packagingId);
      await client.query(`INSERT INTO boms (tenant_id,id,packaging_id,version,status) VALUES ($1,$2,$3,$4,'approved')`, [tenantId, bom.bomId, bom.packagingId, bom.version]);
      for (const [componentId, line] of bom.lines) {
        await client.query(
          'INSERT INTO bom_lines (tenant_id,id,bom_id,component_id,quantity,quantity_unit,quantity_base,quantity_kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [tenantId, randomUUID(), bom.bomId, componentId, line.quantity, line.normalised.unit, line.normalised.base, line.normalised.kind],
        );
      }
      if (bom.supersedes.length) await client.query(`UPDATE boms SET status = 'superseded' WHERE tenant_id = $1 AND id = ANY($2::text[]) AND status = 'approved'`, [tenantId, bom.supersedes]);
    }

    // 4. Composition edges, after every packaging record exists. The database refuses a cycle; that refusal rolls back the request.
    for (const item of plan.packaging) {
      for (const edge of item.edges ?? []) {
        try {
          await client.query(
            `INSERT INTO packaging_composition (tenant_id,id,parent_packaging_id,child_packaging_id,quantity) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (tenant_id,parent_packaging_id,child_packaging_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
            [tenantId, randomUUID(), item.id, edge.packagingId, edge.quantity],
          );
        } catch (error) {
          if (error?.code === '23514') throw fail('COMPOSITION_CYCLE', `Packaging ${item.id} cannot contain ${edge.packagingId}: ${error.message}`, 422, { conflict: { parent: item.id, child: edge.packagingId } });
          throw error;
        }
      }
    }

    // 5. The change log of Article 15(4), with the person's decision, for every changed existing packaging.
    for (const packagingId of needed) {
      const decision = decisionFor(packagingId);
      const reasons = plan.affected.get(packagingId);
      const kind = decision.changeKind ?? (reasons.has('bom') || reasons.has('composition') ? 'design' : 'characteristics');
      const entryId = randomUUID();
      await client.query(
        `INSERT INTO packaging_change_log (tenant_id, id, packaging_id, changed_at, change_kind, change_description, conformity_may_be_affected, reassessment_required, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [tenantId, entryId, packagingId, decision.changedAt ?? today, kind, changeDescription(packagingId, plan, reasons, decision, importId), decision.conformityMayBeAffected, decision.reassessmentRequired, identity.actorId],
      );
      await appendAudit(client, {
        action: 'packaging.change_log_entry_recorded',
        entityType: 'packaging_change_log_entry', entityId: entryId,
        payload: { entryId, packagingId, changedAt: decision.changedAt ?? today, changeKind: kind, conformityMayBeAffected: decision.conformityMayBeAffected, reassessmentRequired: decision.reassessmentRequired, reassessmentAssessmentId: null, supersedesId: null, importId },
      });
      touched.add(packagingId);
    }

    // 6. Audit of every changed record with the value before and after (identifiers and values, never free text of a decision).
    for (const item of differences) {
      if (item.action === 'create') continue;
      await appendAudit(client, {
        action: item.entity === 'bill_of_materials' ? 'master_data.bom_version_created' : 'master_data.record_changed',
        entityType: `master_data_${item.entity}`, entityId: item.id,
        payload: { importId, entity: item.entity, id: item.id, action: item.action, packagingId: item.packagingId ?? undefined, version: item.version, previousVersion: item.previousVersion, previousBomId: item.previousBomId, changes: auditChanges(item.fields ?? item.lineChanges) },
      });
    }

    // 7. Evidence requirements follow the new data (the existing reconciliation), then the scope of who still owes what.
    const touchedIds = [...touched];
    const reconciled = touchedIds.length ? await reconcileEvidenceRequirements(client, { tenantId, at: now, packagingIds: touchedIds }) : { created: 0 };
    const scope = touchedIds.length ? await syncRequirementScope(client, tenantId, touchedIds) : { superseded: 0, restored: 0 };

    const summary = {
      ...summaryBase, id: importId, status: 'applied', dryRun: false, replayed: false,
      changeLogEntries: needed.length, evidenceRequirements: { created: reconciled.created, superseded: scope.superseded, restored: scope.restored },
    };
    await appendAudit(client, {
      action: 'master_data.import_applied',
      entityType: 'master_data_import', entityId: importId,
      payload: { importId, checksum, counts: summary.counts, changeLogEntries: needed.length, evidenceRequirements: summary.evidenceRequirements },
    });
    try {
      await client.query(
        'INSERT INTO master_data_import_runs (tenant_id,id,idempotency_key,checksum,mode,summary,created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',
        [tenantId, importId, idempotencyKey, checksum, 'update', JSON.stringify(summary), identity.actorId],
      );
    } catch (error) {
      if (error?.code === '23505') throw fail('IDEMPOTENCY_CONFLICT', 'Idempotency key content conflict.', 409);
      throw error;
    }
    return summary;
  });
}

// R2-10: the audit chain is kept for as long as the record and cannot be corrected, so it receives what changed and a fingerprint of the
// before and after values, never the values themselves (a name, a description or a note is free text, and it may be personal data).
// The values stay in the change log (packaging_change_log) and in the stored record.
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
export function auditChanges(changes) {
  return (changes ?? []).map((entry) => {
    const out = {};
    if (entry.field !== undefined) out.field = entry.field;
    if (entry.componentId !== undefined) out.componentId = entry.componentId;
    if (entry.change !== undefined) out.change = entry.change;
    out.beforeSha256 = fingerprint(entry.before);
    out.afterSha256 = fingerprint(entry.after);
    return out;
  });
}

async function updateById(client, table, tenantId, id, columns, extra = '') {
  if (!columns.length) return;
  const sets = columns.map(([column], position) => `${column} = $${position + 3}`).join(', ');
  await client.query(`UPDATE ${table} SET ${sets}${extra} WHERE tenant_id = $1 AND id = $2`, [tenantId, id, ...columns.map(([, value]) => value)]);
}

/**
 * Who still owes evidence for these packagings. A requirement of a kind that concerns the packaging itself is owed by the packaging's
 * own supplier; a requirement of a kind that concerns the suppliers of the components (Article 16) is owed by the packaging's
 * supplier and by the suppliers of the components of its latest approved bill of materials. A requirement of anybody else is
 * marked `superseded` (never deleted: its files stay with it); a `superseded` requirement of a supplier that counts again is
 * restored.
 */
export async function syncRequirementScope(client, tenantId, packagingIds) {
  const own = (await client.query('SELECT id, supplier_id FROM packaging WHERE tenant_id = $1 AND id = ANY($2::text[])', [tenantId, packagingIds])).rows;
  const components = (await client.query(
    `SELECT DISTINCT b.packaging_id, c.supplier_id
       FROM boms b
       JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
       JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
      WHERE b.tenant_id = $1 AND b.packaging_id = ANY($2::text[]) AND b.status = 'approved'
        AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')`,
    [tenantId, packagingIds],
  )).rows;
  const ofPackaging = new Set(own.map((row) => `${row.id}\u001f${row.supplier_id}`));
  const ofComponents = new Set([...ofPackaging, ...components.map((row) => `${row.packaging_id}\u001f${row.supplier_id}`)]);
  const allowedFor = (row) => (COMPONENT_SUPPLIER_EVIDENCE_TYPES.includes(row.evidence_type) ? ofComponents : ofPackaging).has(`${row.packaging_id}\u001f${row.supplier_id}`);
  const requirements = (await client.query('SELECT id, packaging_id, supplier_id, evidence_type, status FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, packagingIds])).rows;
  const toSupersede = requirements.filter((row) => row.status !== 'superseded' && !allowedFor(row)).map((row) => row.id);
  const toRestore = requirements.filter((row) => row.status === 'superseded' && allowedFor(row)).map((row) => row.id);
  if (toSupersede.length) await client.query(`UPDATE evidence_requirements SET status = 'superseded' WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, toSupersede]);
  if (toRestore.length) await client.query(`UPDATE evidence_requirements SET status = 'required' WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, toRestore]);
  return { superseded: toSupersede.length, restored: toRestore.length };
}

