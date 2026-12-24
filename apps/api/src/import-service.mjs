import { createHash, randomUUID } from 'node:crypto';
import { assertCatalogueRowLimits } from './bulk-csv.mjs';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { normaliseQuantity } from '@openppwr/packaging-domain';
import { reconcileEvidenceRequirements, ruleRaisesRequirements } from './evidence-requirements-service.mjs';
import { parseCsv as readRfc4180 } from '../../../packages/packaging-master/src/epr.mjs';

export const supportedTypes = new Set(['sales','grouped','transport','ecommerce','reusable']);
// 1.1 is 1.0 plus optional mass and unit. A payload that states 1.0 keeps working unchanged and a payload
// that states 1.1 may carry `packaging[].mass` and any supported `bom.lines[].unit`; neither field is
// required in either version, because a deployment that has never weighed its packaging must keep importing.
const supportedSchema = '1.0';
export const supportedSchemas = new Set(['1.0', '1.1', '1.2']);
// The units the import accepts for a bill-of-materials quantity. Until this list existed the contract
// validated `unit` and accepted only `piece`, then discarded the value because there was no column for it —
// so a component supplied by mass could not be expressed at all.
export const supportedQuantityUnits = new Set(['piece', 'mg', 'g', 'kg', 'ml', 'l', 'cm3', 'm3']);
export const supportedMassUnits = new Set(['mg', 'g', 'kg']);
const supportedVolumeUnits = new Set(['ml', 'l', 'cm3', 'm3']);
export const supportedPackagingLevels = new Set(['sales', 'grouped', 'transport', 'ecommerce']);
// What `bom_lines` can store: `quantity numeric(14,6)` and the normalised `quantity_base numeric(16,6)`. A
// figure outside either, or one that rounds to zero at six decimals, used to pass validation and then fail in
// the database, which `app.mjs` reports as a 500 — advice to retry a file that can never import.
const maxBomQuantity = 99999999.999999;
const maxBomQuantityBase = 9999999999.999999;

// Leading `#` lines are skipped before the header is read.
//
// Not a convenience: without this the product rejected its own sample files. Every CSV this repository
// publishes for operators to import \u2014 the valid set, the supplemental set and the deliberately invalid set \u2014
// is written with `# FICTIONAL ACME SAMPLE \u2014 NOT A REAL COMPLIANCE DOCUMENT` as its first line, so that a
// copy of one found loose on a disk identifies itself as fiction rather than being mistaken for a real
// compliance record. That marker is worth keeping. Reading it as the header row was not: a first-time
// evaluator following the walkthrough downloaded the sample they were told to import and got
// `IMPORT_CSV_HEADER_INVALID` from a file this project generated, exported and shipped itself.
//
// The tests never caught it because they import `createAcmeSupplementalCsv()` \u2014 the generator's return
// value, which has no marker \u2014 while what an operator actually receives is the *exported file*, which does.
// The two had drifted apart and nothing compared them.
//
// Skipping rather than tolerating anywhere: a `#` line is only special before the header. After it, a row
// whose first field begins with `#` is data, and treating it as a comment would silently drop a record.
function parseCsv(text) {
  // The syntax is RFC 4180 (quoted cells, commas and line breaks inside quotes, doubled quotes), read by the same reader the
  // bulk register import uses. Until 1.3.0 this split every line on commas, so a name such as "Box, large" moved every
  // later cell one column to the right. A file with no quotes reads exactly as before.
  const allLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const firstDataLine = allLines.findIndex((line) => line !== '' && !line.startsWith('#'));
  const body = firstDataLine === -1 ? '' : allLines.slice(firstDataLine).join('\n');
  const read = readRfc4180(body);
  if (read.errors.length) throw Object.assign(new Error(`CSV syntax is invalid at line ${read.errors[0].line}.`), { code: 'IMPORT_CSV_SYNTAX_INVALID', status: 422, line: read.errors[0].line });
  const lines = read.records;
  if (lines.length < 2) throw Object.assign(new Error('CSV contains no rows.'), { code: 'IMPORT_CSV_EMPTY', status: 422 });
  // Four accepted headers, each an exact match in a fixed column order. The 1.0 shape is unchanged, down to
  // column order, because three sample files and every operator's existing export are written to it. The two
  // optional column groups are appended to it and never inserted into it: the mass pair (`massValue`,
  // `massUnit`) and the bill-of-materials pair (`componentQuantities`, `componentUnits`). A group is whole or
  // absent — a header carrying `componentQuantities` without `componentUnits` is refused, because a quantity
  // with no unit is the figure this contract exists to stop accepting. A version is inferred from the header
  // rather than asked for in a CSV, which has nowhere to state one.
  const headers = lines[0].fields.map((item) => item.trim());
  const shape = csvHeaderShapes.find((candidate) => JSON.stringify(candidate) === JSON.stringify(headers));
  if (!shape) throw Object.assign(new Error(`CSV header does not match schema 1.0, 1.1 or 1.2. Required columns: ${csvBaseColumns.join(',')}. Optional, appended in this order: ${csvMassColumns.join(',')} and/or ${csvQuantityColumns.join(',')} and/or ${csvFoodContactColumns.join(',')} and/or ${csvLevelColumns.join(',')}.`), { code: 'IMPORT_CSV_HEADER_INVALID', status: 422 });
  const carriesMass = shape.includes('massValue');
  const carriesQuantities = shape.includes('componentQuantities');
  const carriesFoodContact = shape.includes('foodContact');
  const carriesLevel = shape.includes('packagingLevel');
  return {
    // The version a header implies, not a version anybody declared: a CSV has nowhere to state one. Food
    // contact is the only 1.2 column, so its presence is what distinguishes 1.2 from 1.1.
    schemaVersion: carriesFoodContact ? '1.2' : (carriesMass || carriesQuantities || carriesLevel ? '1.1' : supportedSchema),
    suppliers: [], materials: [], components: [],
    packaging: lines.slice(1).map((line) => {
      const values = line.fields.map((item) => item.trim());
      const row = Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']));
      const findings = [];
      // A header with the quantity columns is a promise that every cell is where the header says. A cell
      // beyond the last column is a sign it is not — typically a decimal comma inside a quantity, which
      // splits one number into two cells and would otherwise be dropped without a word. The 1.0 and mass-only
      // shapes keep ignoring trailing cells, exactly as before.
      if (carriesQuantities && values.length > headers.length) findings.push(error('CSV_ROW_COLUMN_COUNT_INVALID', 'row'));
      const packagingRow = {
        id: row.id,
        name: row.name,
        packagingType: row.packagingType,
        country: row.country,
        supplierId: row.supplierId,
        recycledContentPct: row.recycledContentPct === '' ? null : Number(row.recycledContentPct),
        // An empty mass column is "not stated", which is a legitimate state and must not become a zero.
        mass: carriesMass && row.massValue !== '' ? { value: Number(row.massValue), unit: row.massUnit || 'g' } : null,
        foodContact: carriesFoodContact ? parseCsvFoodContact(row.foodContact, findings) : null,
        // Version 2 columns (packaging level and the reusable flag): an empty cell states nothing and leaves the key out.
        ...(carriesLevel && row.packagingLevel !== '' ? { packagingLevel: row.packagingLevel } : {}),
        ...(carriesLevel && row.reusable !== '' ? { reusable: row.reusable === 'true' ? true : (row.reusable === 'false' ? false : row.reusable) } : {}),
        bom: { id: row.bomId, version: Number(row.bomVersion), lines: carriesQuantities ? parseBomLines(row, findings) : row.componentIds.split('|').filter(Boolean).map((componentId) => ({ componentId, quantity: 1, unit: 'piece' })) },
      };
      if (findings.length) csvRowFindings.set(packagingRow, findings);
      return packagingRow;
    }),
  };
}

// Food contact as a CSV cell. Three states, and the third one is the point: an empty cell is "not
// established", which keeps the PFAS evidence requirement, while `false` removes it. Anything else is a
// finding rather than a guess — `yes`, `1`, `Y` and a stray space each mean something to somebody, and a
// parser that accepts them all decides on the operator's behalf which of those meant "no".
//
// The values are deliberately the two JSON literals and nothing else, so a file exported from this product
// and a file hand-written against the documentation agree.
export function parseCsvFoodContact(cell, findings = []) {
  const value = (cell ?? '').trim();
  if (value === '') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  findings.push(error('CSV_FOOD_CONTACT_INVALID', 'foodContact'));
  return null;
}

// Findings the parser makes while it still has the raw cells, keyed by the row object it built. Kept beside
// the payload rather than on it: a JSON payload is input a client shapes, and a property on the row would
// let that client write its own findings into the report. Only an object this module created is a key.
const csvRowFindings = new WeakMap();

// The findings the CSV reader made about one packaging row (a cell beyond the last column, a food contact cell that is no literal, a quantity list
// of another length than the identifiers). The unified import of version 2 reads the same file and reports them row by row.
export const csvFindingsOf = (row) => csvRowFindings.get(row) ?? [];

const csvBaseColumns = ['id','name','packagingType','country','supplierId','recycledContentPct','bomId','bomVersion','componentIds'];
const csvMassColumns = ['massValue','massUnit'];
const csvQuantityColumns = ['componentQuantities','componentUnits'];
// Schema 1.2, added 2026-12-21 by owner decision. Food contact decides whether the PFAS restriction of
// Article 5(5) applies at all, and a CSV had no way to say it: every packaging imported from a file therefore
// kept a PFAS evidence requirement, industrial packaging included, because absent data is "not established"
// and must never be read as "no food contact". An operator importing five hundred industrial packagings got
// five hundred gaps that could only be closed one at a time through the API, and a gap that cannot
// conveniently be closed teaches people to ignore gaps.
//
// A single column, not a pair: it carries one fact. Empty means not stated and stays `null`.
const csvFoodContactColumns = ['foodContact'];
// The two columns version 2 keeps on a packaging instead of the retired packaging type: the level and the reusable flag (`true` or `false`).
// Appended last, like every group; a header that carries them states them for every row, an empty cell states nothing.
const csvLevelColumns = ['packagingLevel', 'reusable'];
// The shapes are generated from the optional groups rather than listed, so adding a fourth group does not mean
// writing out sixteen headers and getting one of them subtly wrong. The order of the groups in this array is
// the order they must appear in a header: a group is appended to the 1.0 shape and never inserted into it,
// because three sample files and every operator's existing export are written to that shape.
const csvOptionalGroups = [csvMassColumns, csvQuantityColumns, csvFoodContactColumns, csvLevelColumns];
const csvHeaderShapes = (() => {
  const shapes = [];
  for (let mask = 0; mask < 2 ** csvOptionalGroups.length; mask += 1) {
    const shape = [...csvBaseColumns];
    for (const [index, group] of csvOptionalGroups.entries()) {
      if (mask & (1 << index)) shape.push(...group);
    }
    shapes.push(shape);
  }
  return shapes;
})();

// A plain decimal and nothing else: at most eight integer digits and six decimals, which is what
// `bom_lines.quantity numeric(14,6)` holds. Not `Number(cell)`, which reads `''` as 0, `'0x10'` as 16 and
// `'1e3'` as 1000 — each a quantity the operator did not write. Anything that is not this shape becomes NaN,
// which the validator reports as BOM_QUANTITY_INVALID with the rest of the row's findings.
const csvDecimalPattern = /^(?:\d{1,8}(?:\.\d{1,6})?|\.\d{1,6})$/u;
function parseCsvDecimal(cell) { return csvDecimalPattern.test(cell) ? Number(cell) : Number.NaN; }

function splitCsvList(cell) { return cell === '' ? [] : cell.split('|').map((item) => item.trim()); }

// The three lists are positional: the n-th identifier takes the n-th quantity and the n-th unit. Nothing is
// dropped on the way — an empty segment is a component with no identifier, a missing quantity is NaN and a
// missing unit is the empty string, and each is reported by the validator under the same code the JSON
// contract uses. There is no default unit: a quantity with no unit is a row error, not `piece`.
//
// A list that is stated but a different length from the identifiers is a finding of its own, because the
// positions no longer mean anything. A cell that is entirely empty is not: it states nothing, so each
// component is simply missing its quantity or its unit, and that is what is reported.
function parseBomLines(row, findings) {
  const ids = splitCsvList(row.componentIds);
  const quantities = splitCsvList(row.componentQuantities);
  const units = splitCsvList(row.componentUnits);
  if ([quantities, units].some((list) => list.length > 0 && list.length !== ids.length)) findings.push(error('BOM_LIST_LENGTH_MISMATCH', 'bom.lines'));
  return ids.map((componentId, index) => ({ componentId, quantity: parseCsvDecimal(quantities[index] ?? ''), unit: units[index] ?? '' }));
}

// Exported so a test can assert against the sample files this project actually publishes, rather than
// against the generator that feeds them. That distinction is the whole reason the published CSVs could be
// un-importable while every import test passed.
export function parseImportPayload(raw, contentType) {
  return parsePayload(contentType, Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8'));
}

function parsePayload(contentType, raw) {
  if (contentType.startsWith('text/csv')) return parseCsv(raw.toString('utf8'));
  if (!contentType.startsWith('application/json')) throw Object.assign(new Error('Only JSON and CSV imports are supported.'), { code: 'IMPORT_CONTENT_TYPE_UNSUPPORTED', status: 415 });
  try { return JSON.parse(raw.toString('utf8')); } catch { throw Object.assign(new Error('JSON is malformed.'), { code: 'IMPORT_JSON_INVALID', status: 422 }); }
}

function error(code, field) { return { code, field }; }

// Two accepted spellings, one stored result: `mass: { value, unit }` states the figure in the unit the
// operator's own document uses, and `massG` is the same thing already in grams. Returns null when no mass
// was stated — which is not an error — and the string 'invalid' when one was stated and cannot be read.
// The same two-spellings-one-result shape as the mass: `volume: { value, unit }` in the unit the operator's
// document uses, or `volumeCm3` already normalised.
export function packagingVolume(row) {
  if (row?.volume === null || row?.volume === undefined) {
    if (row?.volumeCm3 === null || row?.volumeCm3 === undefined || row?.volumeCm3 === '') return null;
    return Number(row.volumeCm3) > 0 ? { cm3: Number(row.volumeCm3), sourceUnit: 'cm3' } : 'invalid';
  }
  const value = Number(row.volume?.value);
  const unit = row.volume?.unit;
  if (!(value > 0) || !supportedVolumeUnits.has(unit)) return 'invalid';
  return { cm3: normaliseQuantity(value, unit).base, sourceUnit: unit };
}

// Zero is accepted here and nowhere else among the measurements: a packaging that encloses nothing is a
// true state, while a packaging with no height is a missing measurement rather than a flat one.
export function optionalNonNegative(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 'invalid';
}

export function optionalPositive(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 'invalid';
}

export function packagingMass(row) {
  if (row?.mass === null || row?.mass === undefined) {
    if (row?.massG === null || row?.massG === undefined || row?.massG === '') return null;
    return Number(row.massG) > 0 ? { grams: Number(row.massG), sourceUnit: 'g' } : 'invalid';
  }
  const value = Number(row.mass?.value);
  const unit = row.mass?.unit;
  // `Infinity` is > 0 and reaches `normaliseQuantity`, which refuses it with a plain error — a 500 for a
  // value a CSV cell can carry as text.
  if (!Number.isFinite(value) || !(value > 0) || !supportedMassUnits.has(unit)) return 'invalid';
  return { grams: normaliseQuantity(value, unit).base, sourceUnit: unit };
}

// Shape and range of a bill-of-materials quantity, shared by JSON and CSV: finite, positive, and storable —
// inside the column at six decimals, still above zero once normalised to the base unit and inside that
// column too. Whether the unit is acceptable is a separate finding; with an unsupported unit only the first
// half can be decided, since there is no factor to normalise by.
export function isStorableBomQuantity(line) {
  const quantity = Number(line.quantity);
  if (!Number.isFinite(quantity) || !(Number(quantity.toFixed(6)) > 0) || quantity > maxBomQuantity) return false;
  if (!supportedQuantityUnits.has(line.unit)) return true;
  const { base } = normaliseQuantity(quantity, line.unit);
  return base > 0 && base <= maxBomQuantityBase;
}

// Exported for the unit test of the row report: the validator needs a client that answers four catalogue
// queries, so a test states exactly which suppliers, materials, components and packaging exist without a
// database.
export { validatePayload as validateImportPayload };

async function validatePayload(client, payload) {
  const existing = await Promise.all([
    client.query('SELECT id FROM suppliers'),
    client.query('SELECT id FROM materials'),
    client.query('SELECT id FROM components'),
  ]);
  const supplierIds = new Set([...existing[0].rows.map((row) => row.id), ...(payload.suppliers || []).map((item) => item.id)]);
  const materialIds = new Set([...existing[1].rows.map((row) => row.id), ...(payload.materials || []).map((item) => item.id)]);
  const componentIds = new Set([...existing[2].rows.map((row) => row.id), ...(payload.components || []).map((item) => item.id)]);
  const catalogErrors = [];
  for (const item of payload.suppliers || []) if (!item.id || !item.name) catalogErrors.push(error('SUPPLIER_INVALID', 'suppliers'));
  for (const item of payload.materials || []) {
    if (!item.id || !item.name || !item.family) catalogErrors.push(error('MATERIAL_INVALID', 'materials'));
    if (item.isPlastic !== null && item.isPlastic !== undefined && typeof item.isPlastic !== 'boolean') catalogErrors.push(error('MATERIAL_IS_PLASTIC_INVALID', 'materials.isPlastic'));
  }
  for (const item of payload.components || []) {
    if (!item.id || !item.name || !(Number(item.massG) > 0)) catalogErrors.push(error('COMPONENT_MASS_INVALID', 'components'));
    if (!materialIds.has(item.materialId)) catalogErrors.push(error('COMPONENT_MATERIAL_UNKNOWN', 'components.materialId'));
    if (!supplierIds.has(item.supplierId)) catalogErrors.push(error('COMPONENT_SUPPLIER_UNKNOWN', 'components.supplierId'));
    if (item.recycledContentPct !== null && item.recycledContentPct !== undefined && !(Number(item.recycledContentPct) >= 0 && Number(item.recycledContentPct) <= 100)) catalogErrors.push(error('COMPONENT_RECYCLED_CONTENT_INVALID', 'components.recycledContentPct'));
  }
  const rows = Array.isArray(payload.packaging) ? payload.packaging : [];
  // A composition child may be a packaging already in the catalogue or one arriving in the same file, so
  // both are in scope. Resolved once rather than per row.
  const existingPackaging = await client.query('SELECT id FROM packaging');
  const packagingIds = new Set([...existingPackaging.rows.map((row) => row.id), ...rows.map((row) => row.id).filter(Boolean)]);
  const counts = new Map();
  rows.forEach((row) => counts.set(row.id, (counts.get(row.id) || 0) + 1));
  const rowResults = rows.map((row, index) => {
    const errors = [...catalogErrors, ...(csvRowFindings.get(row) ?? [])];
    if (!supportedSchemas.has(payload.schemaVersion)) errors.push(error('SCHEMA_VERSION_UNSUPPORTED', 'schemaVersion'));
    if (!row.id) errors.push(error('PACKAGING_ID_REQUIRED', 'id'));
    if (row.id && counts.get(row.id) > 1) errors.push(error('PACKAGING_ID_DUPLICATE', 'id'));
    if (!row.name) errors.push(error('PACKAGING_NAME_REQUIRED', 'name'));
    if (!supportedTypes.has(row.packagingType)) errors.push(error('PACKAGING_TYPE_INVALID', 'packagingType'));
    if (!/^[A-Z]{2}$/.test(row.country || '')) errors.push(error('COUNTRY_INVALID', 'country'));
    if (!supplierIds.has(row.supplierId)) errors.push(error('SUPPLIER_UNKNOWN', 'supplierId'));
    if (row.recycledContentPct !== null && row.recycledContentPct !== undefined && !(Number(row.recycledContentPct) >= 0 && Number(row.recycledContentPct) <= 100)) errors.push(error('RECYCLED_CONTENT_INVALID', 'recycledContentPct'));
    // Shape only. A mass that is present must be a positive number in a unit this product can normalise;
    // whether it agrees with the bill of materials is a question for the assessment, not for the parser —
    // an import is atomic over the whole file, so making a 0.6% discrepancy an import error would reject a
    // file of five hundred correct rows along with it.
    const declaredMass = packagingMass(row);
    if (declaredMass === 'invalid') errors.push(error('PACKAGING_MASS_INVALID', 'mass'));
    if (packagingVolume(row) === 'invalid') errors.push(error('PACKAGING_VOLUME_INVALID', 'volume'));
    if (optionalNonNegative(row.contentVolumeCm3) === 'invalid') errors.push(error('PACKAGING_CONTENT_VOLUME_INVALID', 'contentVolumeCm3'));
    for (const dimension of ['lengthMm', 'widthMm', 'heightMm']) {
      if (optionalPositive(row[dimension]) === 'invalid') errors.push(error('PACKAGING_DIMENSION_INVALID', dimension));
    }
    if (row.packagingLevel !== null && row.packagingLevel !== undefined && !supportedPackagingLevels.has(row.packagingLevel)) {
      errors.push(error('PACKAGING_LEVEL_INVALID', 'packagingLevel'));
    }
    if (row.foodContact !== null && row.foodContact !== undefined && typeof row.foodContact !== 'boolean') {
      errors.push(error('PACKAGING_FOOD_CONTACT_INVALID', 'foodContact'));
    }
    if (row.reusable !== null && row.reusable !== undefined && typeof row.reusable !== 'boolean') {
      errors.push(error('PACKAGING_REUSABLE_INVALID', 'reusable'));
    }
    if (row.recycledContentBasis !== null && row.recycledContentBasis !== undefined && !['declared', 'computed_from_bom'].includes(row.recycledContentBasis)) {
      errors.push(error('RECYCLED_CONTENT_BASIS_INVALID', 'recycledContentBasis'));
    }
    // Shape only, as everywhere else in this validator: a child must exist, a quantity must be a whole
    // positive number, and a packaging must not contain itself. Whether the children fit inside the parent
    // is a question for the assessment — it needs volumes that may arrive in a later import, and rejecting
    // the file for it would refuse correct data that is about to be completed.
    if (row.composition !== null && row.composition !== undefined) {
      if (!Array.isArray(row.composition)) errors.push(error('COMPOSITION_INVALID', 'composition'));
      else for (const entry of row.composition) {
        if (!entry?.packagingId || !packagingIds.has(entry.packagingId)) errors.push(error('COMPOSITION_CHILD_UNKNOWN', 'composition.packagingId'));
        if (!Number.isInteger(Number(entry?.quantity)) || Number(entry?.quantity) <= 0) errors.push(error('COMPOSITION_QUANTITY_INVALID', 'composition.quantity'));
        if (entry?.packagingId === row.id) errors.push(error('COMPOSITION_SELF_REFERENCE', 'composition.packagingId'));
      }
    }
    if (!row.bom?.id || !Number.isInteger(Number(row.bom?.version)) || !Array.isArray(row.bom?.lines) || !row.bom.lines.length) errors.push(error('BOM_INVALID', 'bom'));
    for (const line of row.bom?.lines || []) {
      if (!componentIds.has(line.componentId)) errors.push(error('BOM_COMPONENT_UNKNOWN', 'bom.lines.componentId'));
      if (!isStorableBomQuantity(line)) errors.push(error('BOM_QUANTITY_INVALID', 'bom.lines.quantity'));
      if (!supportedQuantityUnits.has(line.unit)) errors.push(error('BOM_UNIT_INVALID', 'bom.lines.unit'));
    }
    return { rowNumber: index + 1, errors };
  });
  if (!rows.length) rowResults.push({ rowNumber: 0, errors: [error('PACKAGING_ROWS_REQUIRED', 'packaging')] });
  return rowResults;
}

async function insertCatalog(client, tenantId, payload) {
  for (const item of payload.suppliers || []) await client.query('INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,$2,$3) ON CONFLICT (tenant_id,id) DO NOTHING', [tenantId,item.id,item.name]);
  // `isPlastic` is written as stated and never inferred from `family`: that column is free text a deployment
  // may have filled with its own names, and a guess there lands in the denominator of the Article 7 share.
  for (const item of payload.materials || []) await client.query('INSERT INTO materials (tenant_id,id,name,family,recycled_content_pct,polymer_code,is_plastic) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,id) DO NOTHING', [tenantId,item.id,item.name,item.family,item.recycledContentPct,item.polymerCode ?? null,typeof item.isPlastic === 'boolean' ? item.isPlastic : null]);
  for (const item of payload.components || []) await client.query('INSERT INTO components (tenant_id,id,name,material_id,supplier_id,mass_g,recycled_content_pct) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,id) DO NOTHING', [tenantId,item.id,item.name,item.materialId,item.supplierId,item.massG,item.recycledContentPct ?? null]);
}

// The catalogue inserts above are `ON CONFLICT DO NOTHING`, so re-importing a supplier or a material is a
// no-op. Packaging, BOMs and BOM lines deliberately are not, and must not be: silently ignoring a
// re-imported packaging record would report success while discarding whatever the operator had corrected,
// which is the worse of the two failures.
//
// But raising the driver's own `23505` is not an answer either. `app.mjs` classifies anything it did not
// raise deliberately as `INTERNAL_ERROR` with a 500 — correctly, so that PostgreSQL's vocabulary never
// reaches a caller — so a re-import surfaced in the browser as "The service could not complete the request.
// Retry shortly", which is advice that can never work: the retry fails identically, for ever. The operator
// is told to wait when what they need to be told is which record already exists.
//
// So it becomes a deliberate 409 naming the record. That is honest about what happened and, until update
// and delete routes exist, it is also the whole story: this beta cannot correct a catalogue record, and an
// error that says so is better than one that implies the problem is transient.
async function insertUnique(client, description, id, text, values) {
  try {
    await client.query(text, values);
  } catch (error) {
    if (error?.code !== '23505') throw error;
    throw Object.assign(new Error(`${description} ${id} already exists in this tenant.`), {
      code: 'IMPORT_RECORD_EXISTS',
      status: 409,
      conflict: { entity: description, id },
    });
  }
}

// `ruleRaisesRequirements` moved to `evidence-requirements-service.mjs` in 1.3.0 together with the rest of requirement
// creation; re-exported so existing imports keep working.
export { ruleRaisesRequirements };

// Evidence requirements are raised for every rule in force, not for the newest one.
//
// This read took `LIMIT 1` and, separately, never filtered on the effective window at all — it ordered by
// `effective_from DESC` and took the first row, so a rule dated into the future would have raised
// requirements before it applied to anything. Both are corrected here: the same selection the assessment
// pass uses decides which rules are in force, and each of them contributes its own requirements. The
// insert stays `ON CONFLICT DO NOTHING` against the (packaging, evidence_type, rule, version) key, so two
// rules asking for the same document produce one requirement per rule and no duplicates within a rule.
async function insertPackaging(client, tenantId, payload, at = new Date()) {
  for (const row of payload.packaging) {
    // `mass_g` is the mass of the packaging itself, without its contents (migration 041). A row that states
    // no mass writes NULL, which reads afterwards as "not stated" — the balance treats that as indeterminate
    // rather than as zero, and zero would make an unweighed packaging look balanced.
    const declaredMass = packagingMass(row);
    const mass = declaredMass && declaredMass !== 'invalid' ? declaredMass : null;
    const declaredVolume = packagingVolume(row);
    const volume = declaredVolume && declaredVolume !== 'invalid' ? declaredVolume : null;
    const contentVolume = optionalNonNegative(row.contentVolumeCm3);
    // `computed_from_composition` is not written here even when a composition arrives: the occupied volume
    // is derived at assessment time from records that can be inspected, and a stored basis would be a second
    // version of a number nothing keeps in step.
    const contentVolumeBasis = contentVolume === null || contentVolume === 'invalid' ? null : 'declared';
    await insertUnique(client, 'packaging', row.id, `INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct,mass_g,mass_source_unit,packaging_level,reusable,volume_cm3,volume_source_unit,content_volume_cm3,content_volume_basis,length_mm,width_mm,height_mm,recycled_content_basis,contact_sensitivity,food_contact) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`, [
      tenantId,row.id,row.name,row.packagingType,row.country,row.supplierId,row.recycledContentPct,
      mass?.grams ?? null,mass?.sourceUnit ?? null,
      row.packagingLevel ?? null, row.reusable ?? null,
      volume?.cm3 ?? null, volume?.sourceUnit ?? null,
      contentVolume === 'invalid' ? null : contentVolume, contentVolumeBasis,
      optionalPositive(row.lengthMm) === 'invalid' ? null : optionalPositive(row.lengthMm),
      optionalPositive(row.widthMm) === 'invalid' ? null : optionalPositive(row.widthMm),
      optionalPositive(row.heightMm) === 'invalid' ? null : optionalPositive(row.heightMm),
      // Defaulted to `declared` whenever a share is present and no basis was stated: every share that
      // reached this product before this column existed was typed by a person, so that is the truthful
      // reading. A share with no basis at all would make an assessment unable to tell a statement from a
      // computation.
      row.recycledContentBasis ?? (row.recycledContentPct === null || row.recycledContentPct === undefined ? null : 'declared'),
      row.contactSensitivity ?? null,
      typeof row.foodContact === 'boolean' ? row.foodContact : null,
    ]);
    await insertUnique(client, 'bill of materials', row.bom.id, `INSERT INTO boms (tenant_id,id,packaging_id,version,status) VALUES ($1,$2,$3,$4,'approved')`, [tenantId,row.bom.id,row.id,row.bom.version]);
    for (const line of row.bom.lines) {
      // The unit was validated and then discarded until migration 041 gave it a column. `quantity` keeps the
      // value as written, because a figure the operator recognises is what makes a report checkable;
      // `quantity_base` and `quantity_kind` are what the arithmetic uses.
      const normalised = normaliseQuantity(line.quantity, line.unit);
      await client.query(
        `INSERT INTO bom_lines (tenant_id,id,bom_id,component_id,quantity,quantity_unit,quantity_base,quantity_kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId,randomUUID(),row.bom.id,line.componentId,line.quantity,normalised.unit,normalised.base,normalised.kind],
      );
    }
  }
  // Requirements are raised once every packaging, bill of materials and component of the file exists: Article 16 reads the
  // component suppliers, so they cannot be computed row by row. The same reconciliation runs when a rule package is loaded
  // and when an assessment starts, which is what makes a packaging imported BEFORE the rules reachable by the rules.
  await reconcileEvidenceRequirements(client, { tenantId, at, packagingIds: payload.packaging.map((row) => row.id) });
  // A second pass, after every packaging row exists. A composition references two packaging records and one
  // file may carry both a pallet and the cartons it holds, in either order; writing the edges inside the
  // first loop would fail on whichever arrived first.
  //
  // Cycles are refused by the database (migration 042), not here. This insert lets that refusal surface as
  // the import error it is, rather than pre-empting it with a check the database would have to repeat.
  for (const row of payload.packaging) {
    for (const entry of row.composition ?? []) {
      try {
        await client.query(
          `INSERT INTO packaging_composition (tenant_id,id,parent_packaging_id,child_packaging_id,quantity) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (tenant_id,parent_packaging_id,child_packaging_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
          [tenantId,randomUUID(),row.id,entry.packagingId,Number(entry.quantity)],
        );
      } catch (error) {
        // The trigger and the check constraint both raise 23514. Translated here so the operator reads what
        // they did wrong instead of a database message, and refused with 422 rather than 500: the file was
        // understood well enough to say precisely which edge cannot exist.
        if (error?.code === '23514') {
          throw Object.assign(new Error(`Packaging ${row.id} cannot contain ${entry.packagingId}: ${error.message}`), {
            code: 'COMPOSITION_CYCLE', status: 422, conflict: { parent: row.id, child: entry.packagingId },
          });
        }
        throw error;
      }
    }
  }
}

// `mode` is explicit. `create` (the default, and the only behaviour before 1.3.0) writes records that do not exist and refuses an
// existing one with a 409. `update` hands the same payload to the master data service, which creates what is missing, changes
// what differs, gives a changed bill of materials a new version and skips what is identical; `dryRun` (update mode only) reports
// the differences field by field and writes nothing. `decisions` is the person's answer, per changed packaging, to whether
// conformity could be affected (Article 15(4)); see `master-data-service.mjs`.
export async function executeImport(pool, identity, { raw, contentType, idempotencyKey, now = new Date(), mode = 'create', dryRun = false, decisions = null }) {
  if (mode !== 'create' && mode !== 'update') throw Object.assign(new Error('Field "mode" must be create or update.'), { code: 'IMPORT_MODE_INVALID', status: 400 });
  if (mode === 'create' && dryRun) throw Object.assign(new Error('A dry run needs the update mode.'), { code: 'IMPORT_MODE_INVALID', status: 400 });
  if (mode === 'update') {
    const { executeMasterDataImport } = await import('./master-data-service.mjs');
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
    return executeMasterDataImport(pool, identity, { payload: parsePayload(contentType, buffer), fromCsv: contentType.startsWith('text/csv'), checksum: createHash('sha256').update('update\n').update(buffer).digest('hex'), idempotencyKey, decisions, dryRun, now });
  }
  if (!idempotencyKey || idempotencyKey.length > 128) throw Object.assign(new Error('A valid Idempotency-Key is required.'), { code: 'IDEMPOTENCY_KEY_REQUIRED', status: 400 });
  const payload = parsePayload(contentType, raw);
  assertCatalogueRowLimits(payload);
  const checksum = createHash('sha256').update(raw).digest('hex');
  return withTenantTransaction(pool, identity, async (client) => {
    const prior = await client.query('SELECT * FROM import_runs WHERE idempotency_key=$1', [idempotencyKey]);
    if (prior.rowCount) {
      if (prior.rows[0].checksum !== checksum) throw Object.assign(new Error('Idempotency key content conflict.'), { code: 'IDEMPOTENCY_CONFLICT', status: 409 });
      return { ...prior.rows[0], replayed: true };
    }
    const rows = await validatePayload(client, payload);
    const rejected = rows.filter((row) => row.errors.length);
    const importId = randomUUID();
    const createdAt = now.toISOString();
    await client.query(
      `INSERT INTO import_runs (tenant_id,id,idempotency_key,checksum,schema_version,status,total_rows,accepted_rows,rejected_rows,errors,created_by,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
      [identity.tenantId,importId,idempotencyKey,checksum,String(payload.schemaVersion || ''),rejected.length ? 'rejected' : 'accepted',rows.length,rejected.length ? 0 : rows.length,rejected.length,JSON.stringify(rejected),identity.actorId,createdAt],
    );
    for (const row of rows) await client.query(
      `INSERT INTO import_row_results (tenant_id,id,import_id,row_number,status,errors) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
      [identity.tenantId,randomUUID(),importId,row.rowNumber,row.errors.length ? 'rejected' : 'accepted',JSON.stringify(row.errors)],
    );
    if (!rejected.length) {
      await insertCatalog(client, identity.tenantId, payload);
      await insertPackaging(client, identity.tenantId, payload, now);
    }
    await appendAudit(client, { tenantId: identity.tenantId, actorId: identity.actorId, action: rejected.length ? 'import.rejected' : 'import.accepted', entityType: 'import_run', entityId: importId, payload: { checksum, totalRows: rows.length, rejectedRows: rejected.length }, occurredAt: createdAt });
    return { id: importId, status: rejected.length ? 'rejected' : 'accepted', totalRows: rows.length, acceptedRows: rejected.length ? 0 : rows.length, rejectedRows: rejected.length, errors: rejected, replayed: false };
  });
}

