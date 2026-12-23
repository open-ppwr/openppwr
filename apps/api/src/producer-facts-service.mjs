// Write and read paths for the registers of migrations 057 and 059, and for the one fact 059 adds to `packaging`.
//
// Regulation (EU) 2025/40, as read from the official text and quoted in the migrations:
//
//   Article 21      an importer or a distributor that places packaging on the market under its own name or trademark, or
//                   modifies packaging already placed on the market in a way that could affect compliance, is considered
//                   to be a manufacturer; when it is a micro-enterprise and its supplier is in the Union, the supplier is
//                   (migration 057).
//   Article 11(1)   nine requirements, (a) to (i), make packaging reusable; Article 11(3) puts the demonstration in the
//                   Annex VII technical information. The re-use system and the declared rotations are Article 11(1)(b)
//                   and Annex VI (migration 059).
//   Article 12(9)   identification of packaging in an extended producer responsibility scheme; Article 44(2) registration
//                   per Member State (migration 059).
//   Article 7(1)    the minimum recycled content differs for single-use plastic beverage bottles (migration 059).
//
// Nothing here concludes anything. The register stores what an operator states; "is considered to be a manufacturer",
// "is reusable" and "is identified in a scheme" are consequences a rule package draws, and no route computes them. A
// condition with no row is not stated, which is neither met nor unmet; a declared number of rotations is compared with
// nothing, because the minimum of Article 11(2) is a delegated act that does not exist yet.
//
// The mechanics (strict input, correction by a new row, one original, audit, 405) live in `append-only-register.mjs`.

import { appendAudit, withTenantTransaction } from '@openppwr/database';
import {
  defineRegister, fail, notFound, operatorScope, packagingScope, resolveMarket, tenantScope,
} from './append-only-register.mjs';

export const DEEMED_MANUFACTURER_ROLES = Object.freeze(['importer', 'distributor']);
export const DEEMED_MANUFACTURER_TRIGGERS = Object.freeze(['own_name_or_trademark', 'modification_of_placed_packaging']);
export const LOOP_TYPES = Object.freeze(['closed_loop', 'open_loop']);
export const REUSE_CONDITION_KINDS = Object.freeze([
  'art_11_1_a_reuse_objective',
  'art_11_1_b_rotations_designed',
  'art_11_1_c_health_safety_hygiene',
  'art_11_1_d_emptied_without_damage',
  'art_11_1_e_refill_keeps_quality_and_safety',
  'art_11_1_f_reconditioning_annex_vi_part_b',
  'art_11_1_g_labels_and_information',
  'art_11_1_h_handling_without_risk',
  'art_11_1_i_recyclable_art_6',
]);

const isModification = (values) => values.triggerKind === 'modification_of_placed_packaging';

// ---------------------------------------------------------------------------------------------------
// Article 21, first subparagraph: the facts that make an importer or a distributor a manufacturer

export const deemedManufacturerFacts = defineRegister({
  prefix: 'DEEMED_MANUFACTURER_FACT',
  table: 'deemed_manufacturer_facts',
  entityType: 'deemed_manufacturer_fact',
  subject: 'packaging, operator and trigger',
  audit: { recorded: 'packaging.deemed_manufacturer_fact_recorded', corrected: 'packaging.deemed_manufacturer_fact_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'operatorId', column: 'operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    { name: 'operatorRole', column: 'operator_role', type: 'enum', values: DEEMED_MANUFACTURER_ROLES, required: true },
    { name: 'triggerKind', column: 'trigger_kind', type: 'enum', values: DEEMED_MANUFACTURER_TRIGGERS, required: true },
    // The text sets no date and none is invented: null = not stated.
    { name: 'occurredOn', column: 'occurred_on', type: 'date' },
    { name: 'modificationDescription', column: 'modification_description', type: 'text', max: 2000, appliesWhen: isModification, notApplicableDetail: 'only the modification trigger has a description' },
    // null = not stated, which is neither "could" nor "could not". Never derived.
    { name: 'modificationCouldAffectCompliance', column: 'modification_could_affect_compliance', type: 'boolean', appliesWhen: isModification, notApplicableDetail: 'only the modification trigger has this statement' },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['operatorId', 'triggerKind'],
  auditFields: ['operatorId', 'operatorRole', 'triggerKind', 'occurredOn', 'modificationCouldAffectCompliance'],
  filters: [
    { param: 'operatorId', column: 'operator_id', type: 'uuid' },
    { param: 'triggerKind', column: 'trigger_kind', type: 'enum', values: DEEMED_MANUFACTURER_TRIGGERS },
  ],
  extraCodes: ['ROLE_NOT_HELD'],
  async check(client, { identity, input, fail: failWith }) {
    // The party must hold the role it is recorded under: Article 21 names importers and distributors only. The database
    // holds the same rule as a composite foreign key; the pre-check gives a code that names the fields.
    const held = await client.query(
      'SELECT 1 FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2 AND role = $3',
      [identity.tenantId, input.operatorId, input.operatorRole],
    );
    if (!held.rowCount) {
      throw failWith('ROLE_NOT_HELD', 'Field "operatorId" names an operator that does not hold the role stated in "operatorRole".');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Article 21, second subparagraph (and Article 25(4)): micro-enterprise status of an operator

export const microEnterpriseStatements = defineRegister({
  prefix: 'MICRO_ENTERPRISE_STATEMENT',
  table: 'operator_micro_enterprise_statements',
  entityType: 'operator_micro_enterprise_statement',
  subject: 'operator and start date',
  audit: { recorded: 'economic_operator.micro_enterprise_statement_recorded', corrected: 'economic_operator.micro_enterprise_statement_corrected' },
  scope: operatorScope,
  fields: [
    // A row saying "not a micro-enterprise" is a statement too; there is no default in either direction.
    { name: 'isMicroEnterprise', column: 'is_micro_enterprise', type: 'boolean', required: true },
    { name: 'validFrom', column: 'valid_from', type: 'date', required: true, allowFuture: true },
    // null = no end stated, which is not read as "still valid".
    { name: 'validTo', column: 'valid_to', type: 'date', allowFuture: true },
    { name: 'basisReference', column: 'basis_reference', type: 'text', max: 500 },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  originalKey: ['validFrom'],
  auditFields: ['isMicroEnterprise', 'validFrom', 'validTo'],
  validate(values, { fail: failWith }) {
    if (values.validTo !== null && values.validFrom !== null && values.validTo < values.validFrom) {
      throw failWith('PERIOD_INVALID', 'Field "validTo" is earlier than "validFrom"; a statement cannot end before it starts.');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Annex VI: the re-use system a reusable packaging circulates in

export const reuseSystems = defineRegister({
  prefix: 'REUSE_SYSTEM',
  table: 'reuse_systems',
  entityType: 'reuse_system',
  subject: 'reuse system',
  audit: { recorded: 'reuse_system.recorded', corrected: 'reuse_system.corrected' },
  scope: tenantScope,
  fields: [
    { name: 'systemName', column: 'system_name', type: 'text', max: 300, required: true },
    { name: 'loopType', column: 'loop_type', type: 'enum', values: LOOP_TYPES },
    { name: 'systemOperatorId', column: 'system_operator_id', type: 'uuid', ref: 'economic_operators' },
    { name: 'description', column: 'description', type: 'text', max: 2000 },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  // A file of the system is a file of the operator that runs it (evidence-scope.mjs).
  evidenceSubject: (input) => ({ operatorId: input.systemOperatorId }),
  filters: [{ param: 'loopType', column: 'loop_type', type: 'enum', values: LOOP_TYPES }],
  auditFields: ['loopType', 'systemOperatorId'],
});

// ---------------------------------------------------------------------------------------------------
// Article 11(1)(b): the system and the rotations a packaging declares

export const reuseDeclarations = defineRegister({
  prefix: 'REUSE_DECLARATION',
  table: 'packaging_reuse_declarations',
  entityType: 'packaging_reuse_declaration',
  subject: 'packaging',
  audit: { recorded: 'packaging.reuse_declaration_recorded', corrected: 'packaging.reuse_declaration_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'reuseSystemId', column: 'reuse_system_id', type: 'uuid', ref: 'reuse_systems' },
    // No minimum is stored or compared: Article 11(2) is a delegated act that does not exist yet.
    { name: 'rotationsDeclared', column: 'rotations_declared', type: 'integer', min: 1, max: 1000000 },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  // One declaration per packaging: a correction is the way to change it.
  originalKey: [],
  auditFields: ['reuseSystemId', 'rotationsDeclared'],
  extraCodes: ['NOTHING_STATED'],
  validate(values, { fail: failWith }) {
    if (values.reuseSystemId === null && values.rotationsDeclared === null) {
      throw failWith('NOTHING_STATED', 'Field "reuseSystemId" or "rotationsDeclared" is required; a declaration that states neither says nothing.');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Article 11(1), points (a) to (i): the nine requirements, one fact each

export const reuseConditions = defineRegister({
  prefix: 'REUSE_CONDITION',
  table: 'packaging_reuse_conditions',
  entityType: 'packaging_reuse_condition',
  subject: 'packaging and requirement',
  audit: { recorded: 'packaging.reuse_condition_recorded', corrected: 'packaging.reuse_condition_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'conditionKind', column: 'condition_kind', type: 'enum', values: REUSE_CONDITION_KINDS, required: true },
    // true or false as stated. There is no "unknown": an unstated requirement has no row.
    { name: 'conditionMet', column: 'condition_met', type: 'boolean', required: true },
    { name: 'statedOn', column: 'stated_on', type: 'date', required: true },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['conditionKind'],
  originalKey: ['conditionKind'],
  auditFields: ['conditionKind', 'conditionMet', 'statedOn'],
  filters: [{ param: 'conditionKind', column: 'condition_kind', type: 'enum', values: REUSE_CONDITION_KINDS }],
});

// ---------------------------------------------------------------------------------------------------
// Article 12(9) and Article 44(2): the reference to the extended producer responsibility registration

export const eprReferences = defineRegister({
  prefix: 'EPR_REFERENCE',
  table: 'packaging_epr_references',
  entityType: 'packaging_epr_reference',
  subject: 'packaging and country',
  audit: { recorded: 'packaging.epr_reference_recorded', corrected: 'packaging.epr_reference_corrected' },
  scope: packagingScope,
  fields: [
    // Optional: when omitted the standing market of the packaging in `countryCode` is used.
    { name: 'marketId', column: 'market_id', type: 'uuid' },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'producerOperatorId', column: 'producer_operator_id', type: 'uuid', ref: 'economic_operators' },
    // The format of the number is for an implementing act under Article 44(14) that is not adopted: free text, bounded.
    { name: 'registrationReference', column: 'registration_reference', type: 'text', max: 128 },
    // null = not stated; true = the packaging is identified as included in the scheme by a symbol in a data carrier.
    { name: 'identifiedByDataCarrier', column: 'identified_by_data_carrier', type: 'boolean' },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['marketId', 'countryCode', 'producerOperatorId', 'identifiedByDataCarrier'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  extraCodes: ['NOTHING_STATED', 'MARKET_MISMATCH'],
  validate(values, { fail: failWith }) {
    if (values.registrationReference === null && values.identifiedByDataCarrier === null) {
      throw failWith('NOTHING_STATED', 'Field "registrationReference" or "identifiedByDataCarrier" is required; a row that states neither says nothing.');
    }
  },
  async check(client, { identity, scope, input, fail: failWith }) {
    input.marketId = await resolveMarket(client, identity.tenantId, scope.columns.packaging_id, input.countryCode, input.marketId, failWith);
  },
});

// ---------------------------------------------------------------------------------------------------
// Articles 7(1)(c) and 7(2)(c): the single-use beverage bottle fact, a column of `packaging`
//
// Not append-only: `openppwr_app` holds UPDATE on `packaging` and the fact sits next to `food_contact` and
// `crystal_glass` (migration 047), which are written the same way - a PATCH where a key sent as null puts the fact back
// to "not stated". The audit action is the one migration 048 registers for facts of the packaging itself.

const BOTTLE_PREFIX = 'BEVERAGE_BOTTLE_FACT';
const bottleFail = (suffix, message, status = 422) => fail(`${BOTTLE_PREFIX}_${suffix}`, message, status);
export const BEVERAGE_BOTTLE_CODES = Object.freeze(['FIELD_REQUIRED', 'FIELD_INVALID', 'FIELD_UNKNOWN', 'RECORD_IMMUTABLE'].map((suffix) => `${BOTTLE_PREFIX}_${suffix}`));

function bottleDto(row) {
  // null = not stated, which is neither "is a bottle" nor "is not".
  return { packagingId: row.id, singleUseBeverageBottle: row.single_use_beverage_bottle ?? null, updatedAt: row.updated_at };
}

export async function getBeverageBottleFact(pool, identity, packagingId) {
  return withTenantTransaction(pool, identity, async (client) => {
    const found = await client.query('SELECT id, single_use_beverage_bottle, updated_at FROM packaging WHERE tenant_id = $1 AND id = $2', [identity.tenantId, packagingId]);
    if (!found.rowCount) throw notFound();
    return bottleDto(found.rows[0]);
  });
}

export function parseBeverageBottleFact(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  }
  for (const key of Object.keys(body)) {
    if (key !== 'singleUseBeverageBottle') {
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw bottleFail('FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
  if (!Object.hasOwn(body, 'singleUseBeverageBottle')) throw bottleFail('FIELD_REQUIRED', 'Field "singleUseBeverageBottle" is required.');
  const value = body.singleUseBeverageBottle;
  if (value !== null && typeof value !== 'boolean') throw bottleFail('FIELD_INVALID', 'Field "singleUseBeverageBottle" must be true, false or null.');
  return value;
}

export async function updateBeverageBottleFact(pool, identity, packagingId, body) {
  const value = parseBeverageBottleFact(body);
  return withTenantTransaction(pool, identity, async (client) => {
    const found = await client.query(
      'SELECT id, single_use_beverage_bottle FROM packaging WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
      [identity.tenantId, packagingId],
    );
    if (!found.rowCount) throw notFound();
    const before = found.rows[0].single_use_beverage_bottle;
    await client.query('UPDATE packaging SET single_use_beverage_bottle = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [identity.tenantId, packagingId, value]);
    await appendAudit(client, {
      action: 'packaging.substance_facts_recorded', entityType: 'packaging', entityId: packagingId,
      payload: { packagingId, changed: ['single_use_beverage_bottle'], singleUseBeverageBottleBefore: before, singleUseBeverageBottleAfter: value },
    });
    const stored = await client.query('SELECT id, single_use_beverage_bottle, updated_at FROM packaging WHERE tenant_id = $1 AND id = $2', [identity.tenantId, packagingId]);
    return bottleDto(stored.rows[0]);
  });
}

// The refusal for PUT and DELETE. RETURNS the error; the route throws it.
export function rejectBeverageBottleRewrite() {
  return bottleFail('RECORD_IMMUTABLE', 'The beverage bottle fact is changed with PATCH only; the resource is not replaced or removed.', 405);
}

export const PRODUCER_FACT_REGISTERS = Object.freeze({
  deemedManufacturerFacts, microEnterpriseStatements, reuseSystems, reuseDeclarations, reuseConditions, eprReferences,
});
