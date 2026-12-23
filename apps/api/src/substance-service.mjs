// Write and read paths for the substance and claim data of migration 047 and the single point of contact of
// migration 048: heavy-metal results, PFAS results, environmental claims and their review, the Article 15(5)
// identification element, the food-contact and crystal-glass facts of a packaging, and the statement that an
// operator's postal address is its single point of contact (Article 15(6)).
//
// Why this file exists. Migration 047 created the tables the K1 rules compute their inputs from, and nothing
// wrote to them: the data entered through SQL only, so an operator could not provide it from the interface and
// every one of those rules stayed UNKNOWN. This is the application half; the database half (row-level security,
// append-only grants, the closed value sets, the composite foreign keys, the audit action registry) is the
// boundary, and every check made here is made again there. The checks here exist to give a stable code and a
// readable message instead of a constraint name.
//
// Properties this file holds, each with a negative control in `test/substance-write.integration.test.mjs`:
//
//   * The tenant comes from the verified identity and from nowhere else. A `tenantId` (or `tenant_id`) in a body
//     is an unknown field and is refused, not ignored: a silently dropped field that looks like it was honoured is
//     the shape of a cross-tenant defect.
//   * Results are append-only. There is no route that changes or removes a result, and the two collection paths
//     answer PUT and DELETE with 405 so a caller is told why instead of reaching an unmatched route. A correction
//     is a new result naming the one it replaces (`supersedesId`), and the replacement must describe the same
//     packaging and the same subject of measurement; a result cannot be "corrected" by a row about something else.
//   * A concentration carries its unit, and the unit must be one `convertConcentration` can convert. A value is
//     never negative, never more than 100 % of the mass, and a result below the detection limit has a limit and
//     no value (the two shapes are mutually exclusive, as in the database).
//   * A measurement date is never in the future, and an expiry date is never before it.
//   * Nothing here decides compliance. The data is recorded as stated; the K1 rules decide what it means.
//   * The audit chain is immutable, so audit payloads carry identifiers, enumerations, units and numbers and never
//     free text such as the wording of an environmental claim.
//
// Error convention: as in `operator-service.mjs`. Every refusal is `Object.assign(new Error(message), { code,
// status })` with an upper-case code this codebase chose; 404 is `RESOURCE_NOT_FOUND` everywhere, so "no such
// object" and "an object that belongs to somebody else" cannot be told apart.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { assertEvidenceBelongs } from './evidence-scope.mjs';
import { CONCENTRATION_UNITS, HEAVY_METALS, convertConcentration } from '@openppwr/packaging-domain';

export const VALUE_QUALIFIERS = Object.freeze(['measured', 'below_detection_limit', 'declared']);
export const PFAS_ANALYSIS_TYPES = Object.freeze(['single_pfas', 'targeted_sum', 'total_fluorine', 'organic_fluorine']);
export const CLAIM_SCOPES = Object.freeze(['packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator']);
export const IDENTIFICATION_KINDS = Object.freeze(['type_number', 'batch_number', 'serial_number', 'other_identifier']);
export const IDENTIFICATION_MEDIA = Object.freeze(['on_packaging', 'data_carrier', 'accompanying_document']);
export const FOOD_CONTACT_BASES = Object.freeze(['intended_use_record', 'supplier_declaration', 'producer_declaration']);
export const CRYSTAL_GLASS_VALUES = Object.freeze(['none', 'partial', 'entire']);

// 100 % of the mass, in mg/kg. A concentration above it is not a measurement of anything.
const MAX_CONCENTRATION_MG_PER_KG = 1_000_000;

// ---------------------------------------------------------------------------------------------------
// Errors

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

// A database refusal that a concurrent request or a bypassed pre-check can still produce, translated into the
// stable code the pre-check would have raised. Anything not listed is rethrown unchanged and surfaces as
// INTERNAL_ERROR, the right answer for a fault nobody anticipated.
function translateDatabaseError(error) {
  if (error?.code === '23505'
    && ['packaging_heavy_metal_results_supersedes_once', 'packaging_pfas_results_supersedes_once'].includes(error.constraint)) {
    return fail('SUBSTANCE_ALREADY_SUPERSEDED', 'The result named in "supersedesId" is already replaced by another result.', 409);
  }
  if (error?.code === '23514') {
    return fail('SUBSTANCE_RESULT_SHAPE_INVALID', 'The values of the request do not form a result the record accepts.');
  }
  // A foreign key that a pre-check passed and a concurrent write then invalidated reads as "not found".
  if (error?.code === '23503') return notFound();
  return error;
}

async function writeTransaction(pool, identity, operation) {
  try {
    return await withTenantTransaction(pool, identity, operation);
  } catch (error) {
    // `withTenantTransaction` has already rolled back by now; this only chooses what the caller is told.
    throw translateDatabaseError(error);
  }
}

// ---------------------------------------------------------------------------------------------------
// Input reading. Strict by design: an unknown field is refused rather than ignored.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// Control characters, and the bidirectional overrides that make a name display as something it is not.
const SINGLE_LINE_FORBIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const EARLIEST_DATE = '2000-01-01';
const LATEST_DATE = '2100-12-31';

function readObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  }
  return value;
}

function rejectUnknownFields(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      // The name is echoed so the caller can find the typo; it is bounded and stripped of anything that is not
      // printable ASCII, because it is attacker-controlled text going into a response.
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw fail('SUBSTANCE_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
}

function present(input, field) {
  const raw = input[field];
  return !(raw === undefined || raw === null || raw === '');
}

function required(field) {
  return fail('SUBSTANCE_FIELD_REQUIRED', `Field "${field}" is required.`);
}

function readText(input, field, { required: mustHave = false, max } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string') throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" must be text.`);
  const value = raw.normalize('NFC').trim();
  if (value === '') {
    if (mustHave) throw required(field);
    return null;
  }
  if (value.length > max) throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" is longer than ${max} characters.`);
  if (SINGLE_LINE_FORBIDDEN.test(value)) throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" contains characters that are not allowed.`);
  return value;
}

function readEnum(input, field, allowed, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !allowed.includes(raw)) {
    throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" is not one of the permitted values.`);
  }
  return raw;
}

function readUuid(input, field, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" must be an identifier.`);
  return raw.toLowerCase();
}

// Three-valued, and never coerced: the string "false" is not false, 0 is not false. `undefined` and `null` both
// mean "not stated"; `explicit` tells a caller who must tell the two apart (a PATCH) whether the key was sent.
function readBoolean(input, field, { required: mustHave = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null) {
    if (mustHave) throw required(field);
    return null;
  }
  if (typeof raw !== 'boolean') throw fail('SUBSTANCE_FIELD_INVALID', `Field "${field}" must be true or false.`);
  return raw;
}

function today(now) {
  return now.toISOString().slice(0, 10);
}

function readDate(input, field, { required: mustHave = false, notInFuture = false, now = new Date() } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !ISO_DATE_PATTERN.test(raw)) {
    throw fail('SUBSTANCE_DATE_INVALID', `Field "${field}" must be a calendar date written YYYY-MM-DD.`);
  }
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next
  // month; comparing the rendering with the input catches both behaviours.
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== raw || raw < EARLIEST_DATE || raw > LATEST_DATE) {
    throw fail('SUBSTANCE_DATE_INVALID', `Field "${field}" must be a calendar date between ${EARLIEST_DATE} and ${LATEST_DATE}.`);
  }
  if (notInFuture && raw > today(now)) {
    throw fail('SUBSTANCE_DATE_IN_FUTURE', `Field "${field}" is a date in the future.`);
  }
  return raw;
}

// A concentration: a JSON number (never a string), finite, not negative, at most six decimals (the column is
// numeric(18,6), which would round a longer value silently and so change a measurement), and at most 100 % of
// the mass once converted. The conversion is `convertConcentration`, the function the rules use, so a unit this
// accepts is a unit the rules can read.
function readConcentration(input, field, unit, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) throw fail('SUBSTANCE_VALUE_INVALID', `Field "${field}" must be a number.`);
  if (raw < 0) throw fail('SUBSTANCE_VALUE_INVALID', `Field "${field}" must not be negative.`);
  if (Number(raw.toFixed(6)) !== raw) throw fail('SUBSTANCE_VALUE_INVALID', `Field "${field}" has more than six decimal places.`);
  let inMgPerKg;
  try {
    inMgPerKg = convertConcentration(raw, unit, 'mg/kg');
  } catch {
    throw fail('SUBSTANCE_VALUE_INVALID', `Field "${field}" cannot be converted from the unit given.`);
  }
  if (inMgPerKg > MAX_CONCENTRATION_MG_PER_KG) throw fail('SUBSTANCE_VALUE_INVALID', `Field "${field}" is more than the whole mass.`);
  return raw;
}

function readUnit(input) {
  const unit = readEnum({ valueUnit: input.valueUnit }, 'valueUnit', CONCENTRATION_UNITS, { required: true });
  return unit;
}

// ---------------------------------------------------------------------------------------------------
// Parsing a request into the values the SQL needs

const RESULT_COMMON_FIELDS = ['value', 'valueUnit', 'valueQualifier', 'detectionLimit', 'evidenceId', 'measuredOn', 'expiresOn', 'supersedesId'];

// The part of a result both tables share. Returns the shape the CHECK constraints require: a result below the
// detection limit has a limit and no value, every other result has a value.
function parseResultCommon(input, now) {
  let unit;
  try {
    unit = readUnit(input);
  } catch (error) {
    // A unit outside the list is its own code: it is the one input a caller cannot repair by retrying with
    // another number, and the one the unit list of `convertConcentration` defines.
    if (error.code === 'SUBSTANCE_FIELD_INVALID') throw fail('SUBSTANCE_UNIT_UNSUPPORTED', 'Field "valueUnit" is not a concentration unit the record converts.');
    throw error;
  }
  const qualifier = readEnum(input, 'valueQualifier', VALUE_QUALIFIERS, { required: true });
  const value = readConcentration(input, 'value', unit);
  const detectionLimit = readConcentration(input, 'detectionLimit', unit);
  if (detectionLimit !== null && detectionLimit === 0) throw fail('SUBSTANCE_VALUE_INVALID', 'Field "detectionLimit" must be greater than zero.');
  if (qualifier === 'below_detection_limit') {
    if (value !== null) throw fail('SUBSTANCE_RESULT_SHAPE_INVALID', 'A result below the detection limit has a detection limit and no value.');
    if (detectionLimit === null) throw required('detectionLimit');
  } else if (value === null) {
    throw required('value');
  }
  const measuredOn = readDate(input, 'measuredOn', { notInFuture: true, now });
  const expiresOn = readDate(input, 'expiresOn');
  if (measuredOn !== null && expiresOn !== null && expiresOn < measuredOn) {
    throw fail('SUBSTANCE_PERIOD_INVALID', 'The expiry date "expiresOn" is earlier than the measurement date "measuredOn".');
  }
  return {
    value, unit, qualifier, detectionLimit, measuredOn, expiresOn,
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const HEAVY_METAL_FIELDS = ['componentId', 'metal', ...RESULT_COMMON_FIELDS];
const PFAS_FIELDS = ['componentId', 'sampleId', 'analysisType', 'substanceName', 'casNumber', 'expandedUncertainty',
  'includesPolymericPfas', 'laboratoryAccredited', ...RESULT_COMMON_FIELDS];

function parseHeavyMetalResult(body, now) {
  const input = readObject(body);
  rejectUnknownFields(input, HEAVY_METAL_FIELDS);
  const common = parseResultCommon(input, now);
  return {
    ...common,
    componentId: readText(input, 'componentId', { required: true, max: 256 }),
    metal: readEnum(input, 'metal', HEAVY_METALS, { required: true }),
  };
}

function parsePfasResult(body, now) {
  const input = readObject(body);
  rejectUnknownFields(input, PFAS_FIELDS);
  const common = parseResultCommon(input, now);
  const analysisType = readEnum(input, 'analysisType', PFAS_ANALYSIS_TYPES, { required: true });
  const substanceName = readText(input, 'substanceName', { max: 200 });
  const casNumber = readText(input, 'casNumber', { max: 32 });
  // A single-PFAS result names its substance; the other three describe a sample as a whole and do not.
  if (analysisType === 'single_pfas' && substanceName === null) throw required('substanceName');
  if (analysisType !== 'single_pfas') {
    if (substanceName !== null) throw fail('SUBSTANCE_FIELD_NOT_APPLICABLE', 'Field "substanceName" is recorded only for a single PFAS result.');
    if (casNumber !== null) throw fail('SUBSTANCE_FIELD_NOT_APPLICABLE', 'Field "casNumber" is recorded only for a single PFAS result.');
  }
  return {
    ...common,
    analysisType, substanceName, casNumber,
    componentId: readText(input, 'componentId', { max: 256 }),
    sampleId: readText(input, 'sampleId', { required: true, max: 128 }),
    expandedUncertainty: readConcentration(input, 'expandedUncertainty', common.unit),
    includesPolymericPfas: readBoolean(input, 'includesPolymericPfas'),
    laboratoryAccredited: readBoolean(input, 'laboratoryAccredited'),
  };
}

const CLAIM_FIELDS = ['claimText', 'characteristic', 'scope', 'partReference', 'declaredBeyondMinimum',
  'minimumRequirementReference', 'criterionOrMethodReference', 'evidenceId', 'supersedesId'];

function parseClaim(body) {
  const input = readObject(body);
  rejectUnknownFields(input, CLAIM_FIELDS);
  const scope = readEnum(input, 'scope', CLAIM_SCOPES);
  const partReference = readText(input, 'partReference', { max: 200 });
  if (partReference !== null && scope !== 'part_of_packaging_unit') {
    throw fail('SUBSTANCE_CLAIM_PART_NEEDS_SCOPE', 'A part reference is recorded only for a claim whose scope is "part_of_packaging_unit".');
  }
  return {
    claimText: readText(input, 'claimText', { required: true, max: 2000 }),
    characteristic: readText(input, 'characteristic', { max: 200 }),
    scope, partReference,
    declaredBeyondMinimum: readBoolean(input, 'declaredBeyondMinimum'),
    minimumRequirementReference: readText(input, 'minimumRequirementReference', { max: 500 }),
    criterionOrMethodReference: readText(input, 'criterionOrMethodReference', { max: 500 }),
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const IDENTIFICATION_FIELDS = ['element', 'elementKind', 'medium', 'accompanyingDocumentReason'];

function parseIdentification(body) {
  const input = readObject(body);
  rejectUnknownFields(input, IDENTIFICATION_FIELDS);
  const medium = readEnum(input, 'medium', IDENTIFICATION_MEDIA, { required: true });
  const reason = readText(input, 'accompanyingDocumentReason', { max: 500 });
  if (reason !== null && medium !== 'accompanying_document') {
    throw fail('SUBSTANCE_REASON_NEEDS_DOCUMENT', 'A reason is recorded only for an element carried by an accompanying document.');
  }
  return {
    element: readText(input, 'element', { required: true, max: 128 }),
    elementKind: readEnum(input, 'elementKind', IDENTIFICATION_KINDS, { required: true }),
    medium, accompanyingDocumentReason: reason,
  };
}

const FACT_FIELDS = ['foodContact', 'foodContactBasis', 'crystalGlass', 'crystalGlassConditionsMet', 'crystalGlassManufacturedOn'];

// A PATCH: only the keys sent change, and a key sent as null changes the fact back to "not established". The
// distinction between "not sent" and "sent as null" is the whole point, so it is kept explicit here.
function parseFactsPatch(body) {
  const input = readObject(body);
  rejectUnknownFields(input, FACT_FIELDS);
  const sent = FACT_FIELDS.filter((field) => Object.hasOwn(input, field));
  if (sent.length === 0) throw required('foodContact');
  const patch = {};
  if (sent.includes('foodContact')) patch.food_contact = readBoolean(input, 'foodContact');
  if (sent.includes('foodContactBasis')) patch.food_contact_basis = readEnum(input, 'foodContactBasis', FOOD_CONTACT_BASES);
  if (sent.includes('crystalGlass')) patch.crystal_glass = readEnum(input, 'crystalGlass', CRYSTAL_GLASS_VALUES);
  if (sent.includes('crystalGlassConditionsMet')) patch.crystal_glass_conditions_met = readBoolean(input, 'crystalGlassConditionsMet');
  if (sent.includes('crystalGlassManufacturedOn')) patch.crystal_glass_manufactured_on = readDate(input, 'crystalGlassManufacturedOn');
  return patch;
}

// ---------------------------------------------------------------------------------------------------
// Shared lookups

async function requirePackaging(client, tenantId, packagingId) {
  const found = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
  if (!found.rowCount) throw notFound();
}

// The component must be one of the packaging's own: a result for a component the packaging does not contain is
// read by no rule, so it would sit in the record looking like coverage.
async function requireComponentOfPackaging(client, tenantId, packagingId, componentId) {
  const found = await client.query(
    `SELECT 1 FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
      WHERE b.tenant_id = $1 AND b.packaging_id = $2 AND l.component_id = $3 LIMIT 1`,
    [tenantId, packagingId, componentId],
  );
  if (!found.rowCount) {
    throw fail('SUBSTANCE_COMPONENT_NOT_IN_PACKAGING', 'Field "componentId" names a component that is not in a bill of materials of this packaging.');
  }
}

// The file must exist in the tenant (404, as an unknown file always reads) and belong to THIS packaging (evidence-scope.mjs).
async function requireEvidence(client, tenantId, evidenceId, packagingId) {
  if (evidenceId === null) return;
  const found = await client.query('SELECT 1 FROM evidence_files WHERE tenant_id = $1 AND id = $2', [tenantId, evidenceId]);
  if (!found.rowCount) throw notFound();
  await assertEvidenceBelongs(client, tenantId, evidenceId, { packagingId });
}

const rowDate = (value) => (value === null || value === undefined ? null : value);
const asNumber = (value) => (value === null || value === undefined ? null : Number(value));

// ---------------------------------------------------------------------------------------------------
// Heavy-metal results

const HEAVY_METAL_COLUMNS = `r.id, r.seq, r.packaging_id, r.component_id, r.metal, r.value, r.value_unit, r.value_qualifier,
  r.detection_limit, r.evidence_id, r.measured_on::text AS measured_on, r.expires_on::text AS expires_on, r.supersedes_id,
  r.recorded_by, r.created_at,
  EXISTS (SELECT 1 FROM packaging_heavy_metal_results s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id) AS superseded`;

function heavyMetalDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, componentId: row.component_id, metal: row.metal,
    value: asNumber(row.value), valueUnit: row.value_unit, valueQualifier: row.value_qualifier,
    detectionLimit: asNumber(row.detection_limit), evidenceId: row.evidence_id,
    measuredOn: rowDate(row.measured_on), expiresOn: rowDate(row.expires_on),
    supersedesId: row.supersedes_id, superseded: row.superseded, recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordHeavyMetalResult(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parseHeavyMetalResult(body, now);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireComponentOfPackaging(client, identity.tenantId, packagingId, input.componentId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        `SELECT 1 FROM packaging_heavy_metal_results WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3 AND component_id = $4 AND metal = $5`,
        [identity.tenantId, input.supersedesId, packagingId, input.componentId, input.metal],
      );
      if (!replaced.rowCount) {
        throw fail('SUBSTANCE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded result of the same packaging, component and metal.');
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_heavy_metal_results (tenant_id, id, packaging_id, component_id, metal, value, value_unit, value_qualifier,
                                                  detection_limit, evidence_id, measured_on, expires_on, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [identity.tenantId, id, packagingId, input.componentId, input.metal, input.value, input.unit, input.qualifier,
        input.detectionLimit, input.evidenceId, input.measuredOn, input.expiresOn, input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: 'packaging.heavy_metal_result_recorded', entityType: 'packaging_heavy_metal_result', entityId: id,
      payload: {
        resultId: id, packagingId, componentId: input.componentId, metal: input.metal, value: input.value, valueUnit: input.unit,
        valueQualifier: input.qualifier, supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null,
      },
    });
    const stored = await client.query(`SELECT ${HEAVY_METAL_COLUMNS} FROM packaging_heavy_metal_results r WHERE r.tenant_id = $1 AND r.id = $2`, [identity.tenantId, id]);
    return heavyMetalDto(stored.rows[0]);
  });
}

export async function listHeavyMetalResults(pool, identity, packagingId, { limit, offset, currentOnly = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${HEAVY_METAL_COLUMNS} FROM packaging_heavy_metal_results r
        WHERE r.tenant_id = $1 AND r.packaging_id = $2
          ${currentOnly ? 'AND NOT EXISTS (SELECT 1 FROM packaging_heavy_metal_results s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id)' : ''}
        ORDER BY r.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(heavyMetalDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// PFAS results

const PFAS_COLUMNS = `r.id, r.seq, r.packaging_id, r.component_id, r.sample_id, r.analysis_type, r.substance_name, r.cas_number,
  r.value, r.value_unit, r.value_qualifier, r.detection_limit, r.expanded_uncertainty, r.includes_polymeric_pfas,
  r.laboratory_accredited, r.evidence_id, r.measured_on::text AS measured_on, r.expires_on::text AS expires_on,
  r.supersedes_id, r.recorded_by, r.created_at,
  EXISTS (SELECT 1 FROM packaging_pfas_results s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id) AS superseded`;

function pfasDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, componentId: row.component_id, sampleId: row.sample_id,
    analysisType: row.analysis_type, substanceName: row.substance_name, casNumber: row.cas_number,
    value: asNumber(row.value), valueUnit: row.value_unit, valueQualifier: row.value_qualifier,
    detectionLimit: asNumber(row.detection_limit), expandedUncertainty: asNumber(row.expanded_uncertainty),
    includesPolymericPfas: row.includes_polymeric_pfas, laboratoryAccredited: row.laboratory_accredited,
    evidenceId: row.evidence_id, measuredOn: rowDate(row.measured_on), expiresOn: rowDate(row.expires_on),
    supersedesId: row.supersedes_id, superseded: row.superseded, recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordPfasResult(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parsePfasResult(body, now);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    if (input.componentId !== null) await requireComponentOfPackaging(client, identity.tenantId, packagingId, input.componentId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        `SELECT 1 FROM packaging_pfas_results WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3 AND sample_id = $4 AND analysis_type = $5`,
        [identity.tenantId, input.supersedesId, packagingId, input.sampleId, input.analysisType],
      );
      if (!replaced.rowCount) {
        throw fail('SUBSTANCE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded result of the same packaging, sample and analysis type.');
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_pfas_results (tenant_id, id, packaging_id, component_id, sample_id, analysis_type, substance_name, cas_number,
                                           value, value_unit, value_qualifier, detection_limit, expanded_uncertainty, includes_polymeric_pfas,
                                           laboratory_accredited, evidence_id, measured_on, expires_on, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [identity.tenantId, id, packagingId, input.componentId, input.sampleId, input.analysisType, input.substanceName, input.casNumber,
        input.value, input.unit, input.qualifier, input.detectionLimit, input.expandedUncertainty, input.includesPolymericPfas,
        input.laboratoryAccredited, input.evidenceId, input.measuredOn, input.expiresOn, input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: 'packaging.pfas_result_recorded', entityType: 'packaging_pfas_result', entityId: id,
      payload: {
        resultId: id, packagingId, sampleId: input.sampleId, analysisType: input.analysisType, value: input.value, valueUnit: input.unit,
        valueQualifier: input.qualifier, supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null,
      },
    });
    const stored = await client.query(`SELECT ${PFAS_COLUMNS} FROM packaging_pfas_results r WHERE r.tenant_id = $1 AND r.id = $2`, [identity.tenantId, id]);
    return pfasDto(stored.rows[0]);
  });
}

export async function listPfasResults(pool, identity, packagingId, { limit, offset, currentOnly = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${PFAS_COLUMNS} FROM packaging_pfas_results r
        WHERE r.tenant_id = $1 AND r.packaging_id = $2
          ${currentOnly ? 'AND NOT EXISTS (SELECT 1 FROM packaging_pfas_results s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id)' : ''}
        ORDER BY r.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(pfasDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Environmental claims and their review

// `superseded` and `withdrawn` are computed rather than stored. A stored flag would need an UPDATE on a table
// that deliberately grants none, and a flag is a second place for the same fact to live: the correction row and
// the withdrawal row already say it, and they are the rows an auditor reads.
const CLAIM_COLUMNS = `c.id, c.packaging_id, c.claim_text, c.characteristic, c.scope, c.part_reference, c.declared_beyond_minimum,
  c.minimum_requirement_reference, c.criterion_or_method_reference, c.evidence_id, c.supersedes_id, c.recorded_by, c.created_at,
  EXISTS (SELECT 1 FROM packaging_environmental_claims s WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id) AS superseded,
  (SELECT w.reason FROM packaging_environmental_claim_withdrawals w WHERE w.tenant_id = c.tenant_id AND w.claim_id = c.id) AS withdrawal_reason,
  (SELECT w.withdrawn_at FROM packaging_environmental_claim_withdrawals w WHERE w.tenant_id = c.tenant_id AND w.claim_id = c.id) AS withdrawn_at`;

function claimDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, claimText: row.claim_text, characteristic: row.characteristic, scope: row.scope,
    partReference: row.part_reference, declaredBeyondMinimum: row.declared_beyond_minimum,
    minimumRequirementReference: row.minimum_requirement_reference, criterionOrMethodReference: row.criterion_or_method_reference,
    evidenceId: row.evidence_id, supersedesId: row.supersedes_id, recordedBy: row.recorded_by, createdAt: row.created_at,
    superseded: row.superseded === true,
    withdrawn: row.withdrawn_at !== null && row.withdrawn_at !== undefined,
    withdrawalReason: row.withdrawal_reason ?? null,
    withdrawnAt: row.withdrawn_at ?? null,
  };
}

export async function recordEnvironmentalClaim(pool, identity, packagingId, body) {
  const input = parseClaim(body);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    if (input.supersedesId !== null) {
      // The claim being corrected must belong to this packaging, must still stand, and must not already have
      // been corrected. The database enforces the first and the third as well; this exists so the caller is
      // told which of the three it got wrong instead of receiving a constraint name.
      const replaced = await client.query(
        'SELECT 1 FROM packaging_environmental_claims WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
        [identity.tenantId, input.supersedesId, packagingId],
      );
      if (!replaced.rowCount) {
        throw fail('SUBSTANCE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded claim of the same packaging.');
      }
      const already = await client.query(
        'SELECT 1 FROM packaging_environmental_claims WHERE tenant_id = $1 AND supersedes_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (already.rowCount) {
        throw fail('SUBSTANCE_ALREADY_SUPERSEDED', 'That claim has already been corrected; correct the claim that replaced it.', 409);
      }
      const withdrawn = await client.query(
        'SELECT 1 FROM packaging_environmental_claim_withdrawals WHERE tenant_id = $1 AND claim_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (withdrawn.rowCount) {
        throw fail('SUBSTANCE_CLAIM_WITHDRAWN', 'That claim has been withdrawn and is no longer made; record a new claim instead of correcting it.', 409);
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_environmental_claims (tenant_id, id, packaging_id, claim_text, characteristic, scope, part_reference,
                                                   declared_beyond_minimum, minimum_requirement_reference, criterion_or_method_reference,
                                                   evidence_id, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [identity.tenantId, id, packagingId, input.claimText, input.characteristic, input.scope, input.partReference,
        input.declaredBeyondMinimum, input.minimumRequirementReference, input.criterionOrMethodReference, input.evidenceId,
        input.supersedesId, identity.actorId],
    );
    // The wording of the claim is free text, and the audit chain cannot be erased; the payload carries the
    // structure of the claim and not its words.
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.environmental_claim_recorded' : 'packaging.environmental_claim_corrected',
      entityType: 'packaging_environmental_claim', entityId: id,
      payload: {
        claimId: id, packagingId, scope: input.scope, declaredBeyondMinimum: input.declaredBeyondMinimum,
        hasEvidence: input.evidenceId !== null, supersedesId: input.supersedesId,
      },
    });
    const stored = await client.query(`SELECT ${CLAIM_COLUMNS} FROM packaging_environmental_claims c WHERE c.tenant_id = $1 AND c.id = $2`, [identity.tenantId, id]);
    return claimDto(stored.rows[0]);
  });
}

export async function listEnvironmentalClaims(pool, identity, packagingId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${CLAIM_COLUMNS} FROM packaging_environmental_claims c
        WHERE c.tenant_id = $1 AND c.packaging_id = $2
          ${current ? `AND NOT EXISTS (SELECT 1 FROM packaging_environmental_claims s WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id)
                        AND NOT EXISTS (SELECT 1 FROM packaging_environmental_claim_withdrawals w WHERE w.tenant_id = c.tenant_id AND w.claim_id = c.id)` : ''}
        ORDER BY c.created_at, c.id LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(claimDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// Withdrawing a claim: the operator no longer makes it.
//
// Not a correction. A correction says "what we claim is this instead"; a withdrawal says "we claim nothing
// here". Collapsing the two would have meant superseding with an empty claim, and `claim_text` is deliberately
// NOT NULL with a minimum length, because a claim with no text is not a claim. It would also have lost the
// distinction an auditor most wants: whether the statement was restated or dropped.
//
// Nothing is deleted. The claim stays and reads as withdrawn, with the reason and the time, which is what keeps
// the evidentiary value of a statement made on a market while still letting an operator take it back.
export async function withdrawEnvironmentalClaim(pool, identity, packagingId, claimId, body) {
  const input = readObject(body ?? {});
  rejectUnknownFields(input, ['reason']);
  const reason = readText(input, 'reason', { required: true, max: 2000 });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const claim = await client.query(
      'SELECT 1 FROM packaging_environmental_claims WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
      [identity.tenantId, claimId, packagingId],
    );
    // 404, not 422: a claim that is not there and a claim belonging to another tenant must be indistinguishable,
    // and the tenant case reaches this line because row level security hides the row rather than refusing it.
    if (!claim.rowCount) throw fail('SUBSTANCE_CLAIM_NOT_FOUND', 'No claim with that identifier is recorded for this packaging.', 404);

    const superseded = await client.query(
      'SELECT 1 FROM packaging_environmental_claims WHERE tenant_id = $1 AND supersedes_id = $2',
      [identity.tenantId, claimId],
    );
    if (superseded.rowCount) {
      // Withdrawing a claim that a correction already replaced would leave the correction standing while its
      // predecessor reads as withdrawn, which says two contradictory things about one statement.
      throw fail('SUBSTANCE_ALREADY_SUPERSEDED', 'That claim has already been corrected; withdraw the claim that replaced it.', 409);
    }
    const already = await client.query(
      'SELECT 1 FROM packaging_environmental_claim_withdrawals WHERE tenant_id = $1 AND claim_id = $2',
      [identity.tenantId, claimId],
    );
    if (already.rowCount) throw fail('SUBSTANCE_CLAIM_WITHDRAWN', 'That claim has already been withdrawn.', 409);

    const id = randomUUID();
    await client.query(
      'INSERT INTO packaging_environmental_claim_withdrawals (tenant_id, id, claim_id, reason, withdrawn_by) VALUES ($1,$2,$3,$4,$5)',
      [identity.tenantId, id, claimId, reason, identity.actorId],
    );
    // The reason is free text written by an operator, so the audit payload carries the fact and not the words,
    // the same way the claim itself is audited by its structure.
    await appendAudit(client, {
      action: 'packaging.environmental_claim_withdrawn', entityType: 'packaging_environmental_claim', entityId: claimId,
      payload: { withdrawalId: id, claimId, packagingId },
    });
    const stored = await client.query(`SELECT ${CLAIM_COLUMNS} FROM packaging_environmental_claims c WHERE c.tenant_id = $1 AND c.id = $2`, [identity.tenantId, claimId]);
    return claimDto(stored.rows[0]);
  });
}

// The attestation that the claims register of a packaging was looked at, including a register with no claims. The
// body is empty on purpose: the act is the attestation, and the person and the time come from the identity and the
// clock, not from the caller. A claim recorded after the latest review makes the review stale (047).
export async function recordClaimsReview(pool, identity, packagingId, body) {
  rejectUnknownFields(readObject(body ?? {}), []);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const id = randomUUID();
    await client.query(
      'INSERT INTO packaging_claims_reviews (tenant_id, id, packaging_id, reviewed_by) VALUES ($1,$2,$3,$4)',
      [identity.tenantId, id, packagingId, identity.actorId],
    );
    // Claims that still stand, not every claim ever written. A review that reported the total would count a
    // corrected claim twice and a withdrawn one at all, and the number is the record of what was reviewed.
    const claims = await client.query(
      'SELECT count(*)::integer AS count FROM packaging_environmental_claims_current WHERE tenant_id = $1 AND packaging_id = $2',
      [identity.tenantId, packagingId],
    );
    await appendAudit(client, {
      action: 'packaging.claims_review_recorded', entityType: 'packaging_claims_review', entityId: id,
      payload: { reviewId: id, packagingId, claimCount: claims.rows[0].count },
    });
    const stored = await client.query('SELECT id, packaging_id, reviewed_by, reviewed_at FROM packaging_claims_reviews WHERE tenant_id = $1 AND id = $2', [identity.tenantId, id]);
    return reviewDto(stored.rows[0], claims.rows[0].count);
  });
}

function reviewDto(row, claimCount = undefined) {
  return {
    id: row.id, packagingId: row.packaging_id, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at,
    ...(claimCount === undefined ? {} : { claimCountAtReview: claimCount }),
  };
}

export async function listClaimsReviews(pool, identity, packagingId, { limit, offset }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT id, packaging_id, reviewed_by, reviewed_at FROM packaging_claims_reviews WHERE tenant_id = $1 AND packaging_id = $2
        ORDER BY reviewed_at, id LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map((row) => reviewDto(row)), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Article 15(5) identification

const IDENTIFICATION_COLUMNS = `id, packaging_id, element, element_kind, medium, accompanying_document_reason, recorded_by, created_at`;

function identificationDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, element: row.element, elementKind: row.element_kind, medium: row.medium,
    accompanyingDocumentReason: row.accompanying_document_reason, recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordIdentification(pool, identity, packagingId, body) {
  const input = parseIdentification(body);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_identification (tenant_id, id, packaging_id, element, element_kind, medium, accompanying_document_reason, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [identity.tenantId, id, packagingId, input.element, input.elementKind, input.medium, input.accompanyingDocumentReason, identity.actorId],
    );
    await appendAudit(client, {
      action: 'packaging.identification_recorded', entityType: 'packaging_identification', entityId: id,
      payload: { identificationId: id, packagingId, elementKind: input.elementKind, medium: input.medium },
    });
    const stored = await client.query(`SELECT ${IDENTIFICATION_COLUMNS} FROM packaging_identification WHERE tenant_id = $1 AND id = $2`, [identity.tenantId, id]);
    return identificationDto(stored.rows[0]);
  });
}

export async function listIdentification(pool, identity, packagingId, { limit, offset }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${IDENTIFICATION_COLUMNS} FROM packaging_identification WHERE tenant_id = $1 AND packaging_id = $2
        ORDER BY created_at, id LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(identificationDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Food contact and crystal glass: facts about the packaging itself (columns of `packaging`, migration 047)

const FACT_COLUMNS = 'id, food_contact, food_contact_basis, crystal_glass, crystal_glass_conditions_met, crystal_glass_manufactured_on::text AS crystal_glass_manufactured_on, updated_at';

function factsDto(row) {
  return {
    packagingId: row.id,
    foodContact: row.food_contact,
    foodContactBasis: row.food_contact_basis,
    crystalGlass: row.crystal_glass,
    crystalGlassConditionsMet: row.crystal_glass_conditions_met,
    crystalGlassManufacturedOn: rowDate(row.crystal_glass_manufactured_on),
    updatedAt: row.updated_at,
  };
}

export async function getSubstanceFacts(pool, identity, packagingId) {
  return withTenantTransaction(pool, identity, async (client) => {
    const found = await client.query(`SELECT ${FACT_COLUMNS} FROM packaging WHERE tenant_id = $1 AND id = $2`, [identity.tenantId, packagingId]);
    if (!found.rowCount) throw notFound();
    return factsDto(found.rows[0]);
  });
}

export async function updateSubstanceFacts(pool, identity, packagingId, body) {
  const patch = parseFactsPatch(body);
  return writeTransaction(pool, identity, async (client) => {
    const found = await client.query(`SELECT ${FACT_COLUMNS} FROM packaging WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [identity.tenantId, packagingId]);
    if (!found.rowCount) throw notFound();
    const before = found.rows[0];
    const merged = { ...before, ...patch };
    // The same two combinations the CHECK constraints of migration 047 refuse, stated with a code. A basis
    // without a food-contact statement has nothing to be the basis of; crystal glass facts without crystal glass
    // describe something the packaging is not.
    if (merged.food_contact_basis !== null && merged.food_contact === null) {
      throw fail('SUBSTANCE_FACT_COMBINATION_INVALID', 'The basis of the food-contact statement is recorded only together with a food-contact statement.');
    }
    if ((merged.crystal_glass_conditions_met !== null || merged.crystal_glass_manufactured_on !== null)
      && !['partial', 'entire'].includes(merged.crystal_glass)) {
      throw fail('SUBSTANCE_FACT_COMBINATION_INVALID', 'The crystal glass conditions and the manufacture date are recorded only for crystal glass packaging.');
    }
    const columns = Object.keys(patch);
    const assignments = columns.map((column, index) => `${column} = $${index + 3}`);
    await client.query(
      `UPDATE packaging SET ${assignments.join(', ')}, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [identity.tenantId, packagingId, ...columns.map((column) => patch[column])],
    );
    await appendAudit(client, {
      action: 'packaging.substance_facts_recorded', entityType: 'packaging', entityId: packagingId,
      payload: {
        packagingId,
        changed: columns,
        foodContactBefore: before.food_contact, foodContactAfter: merged.food_contact,
        crystalGlassBefore: before.crystal_glass, crystalGlassAfter: merged.crystal_glass,
      },
    });
    const stored = await client.query(`SELECT ${FACT_COLUMNS} FROM packaging WHERE tenant_id = $1 AND id = $2`, [identity.tenantId, packagingId]);
    return factsDto(stored.rows[0]);
  });
}

// ---------------------------------------------------------------------------------------------------
// Article 15(6): is the postal address the single point of contact

function contactPointDto(row) {
  return {
    id: row.id, operatorId: row.operator_id, singlePointOfContact: row.single_point_of_contact,
    recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordContactPoint(pool, identity, operatorId, body) {
  const input = readObject(body);
  rejectUnknownFields(input, ['singlePointOfContact']);
  const singlePointOfContact = readBoolean(input, 'singlePointOfContact', { required: true });
  return writeTransaction(pool, identity, async (client) => {
    const operator = await client.query(
      `SELECT o.address_line, o.city, o.country_code FROM economic_operators o WHERE o.tenant_id = $1 AND o.id = $2`,
      [identity.tenantId, operatorId],
    );
    if (!operator.rowCount) throw notFound();
    // The statement is about the postal address. An operator with no address has nothing to say it about, and a
    // `true` for it would be read by the Article 15(6) check as a fact about an address that does not exist.
    const { address_line: addressLine, city, country_code: countryCode } = operator.rows[0];
    if (singlePointOfContact === true && (addressLine === null || city === null || countryCode === null)) {
      throw fail('SUBSTANCE_CONTACT_POINT_NEEDS_ADDRESS', 'The operator has no complete postal address that could be its single point of contact.');
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO economic_operator_contact_points (tenant_id, id, operator_id, single_point_of_contact, recorded_by) VALUES ($1,$2,$3,$4,$5)`,
      [identity.tenantId, id, operatorId, singlePointOfContact, identity.actorId],
    );
    await appendAudit(client, {
      action: 'economic_operator.contact_point_recorded', entityType: 'economic_operator', entityId: operatorId,
      payload: { statementId: id, operatorId, singlePointOfContact },
    });
    const stored = await client.query(
      'SELECT id, operator_id, single_point_of_contact, recorded_by, created_at FROM economic_operator_contact_points WHERE tenant_id = $1 AND id = $2',
      [identity.tenantId, id],
    );
    return contactPointDto(stored.rows[0]);
  });
}

// The current statement and the history behind it. `current` is null when nothing was stated, which is not false.
export async function getContactPoint(pool, identity, operatorId) {
  return withTenantTransaction(pool, identity, async (client) => {
    const operator = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [identity.tenantId, operatorId]);
    if (!operator.rowCount) throw notFound();
    const history = await client.query(
      `SELECT id, operator_id, single_point_of_contact, recorded_by, created_at FROM economic_operator_contact_points
        WHERE tenant_id = $1 AND operator_id = $2 ORDER BY seq`,
      [identity.tenantId, operatorId],
    );
    const items = history.rows.map(contactPointDto);
    return { operatorId, current: items.length ? items[items.length - 1] : null, history: items };
  });
}

// ---------------------------------------------------------------------------------------------------
// Append-only enforcement at the route

// The refusal for PUT and DELETE on a result collection. A result is never changed or removed: the runtime
// principal holds no UPDATE and no DELETE on the two result tables (047), and the route says so with a status
// that names the reason (405) instead of leaving the caller to an unmatched route. A correction is a new result
// that names the one it replaces.
export function rejectResultRewrite() {
  return fail('SUBSTANCE_RESULT_IMMUTABLE', 'A recorded result is not changed or removed; a corrected result is recorded as a new result that names the result it replaces.', 405);
}
