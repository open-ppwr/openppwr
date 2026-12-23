// Economic operators of Regulation (EU) 2025/40: who they are, which role each holds, for which packaging, and
// who supplied whom.
//
// Until migration 045 the only relation between a party and a packaging was `packaging.supplier_id`, a label
// for "whose evidence is expected". The Regulation attaches its obligations to roles instead — manufacturer
// (Article 15), authorised representative (17), importer (18), distributor (19), fulfilment service provider
// (20) — lets an importer or distributor be treated as the manufacturer (21), and requires every operator to
// name its suppliers and customers on request (22). This file is the application's half of that model; the
// database half (closed role set, foreign keys, row-level security, three trigger rules) is migration 045 and
// is the boundary. Everything checked here is checked again there, so a caller that bypasses this file gains
// nothing — the checks here exist to give a stable code and a clear message instead of a constraint name.
//
// What this file deliberately does not do:
//
//   * It does not decide compliance. It records what an operator states; whether a marking is sufficient or a
//     registration required is for a rule package.
//   * It does not validate a producer registration number against a format. Article 44(14) fixes the format by
//     implementing act and, as of 2026-12-18, no such act has been adopted.
//   * It does not infer Article 21. A party treated as the manufacturer holds both roles and declares the basis.
//   * It does not put names into the audit chain. The chain is immutable; a sole trader's name is personal data,
//     and what cannot be erased should not be written. Audit payloads carry identifiers, roles and dates.
//
// Error convention: every refusal is `Object.assign(new Error(message), { code, status })` with an upper-case code
// this codebase chose, as in `evidence-service.mjs`. 404 is `RESOURCE_NOT_FOUND` everywhere, so "no such object"
// and "an object that belongs to somebody else" cannot be told apart; a malformed identifier in a request body is
// a 422 about the caller's input, which says nothing about what exists.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';

// The closed set. The same six words are the CHECK on `economic_operator_roles.role`; a seventh role needs a
// migration and a decision, not a request.
export const OPERATOR_ROLES = Object.freeze([
  'manufacturer', 'authorised_representative', 'importer', 'distributor', 'fulfilment_service_provider', 'supplier',
]);
// Roles whose holder names itself on the packaging or in the accompanying documents, and so must be reachable
// by post (Articles 15(6), 17, 18(3)). Also enforced by a trigger on `economic_operator_roles`.
export const ADDRESS_REQUIRED_ROLES = Object.freeze(['manufacturer', 'authorised_representative', 'importer']);
export const DESIGNATION_BASES = Object.freeze(['own_name_or_trademark', 'modification']);
export const MANUFACTURER_DETAILS_LOCATIONS = Object.freeze(['on_packaging', 'in_code', 'accompanying_document']);
// Article 18(3) names its own media for the importer's details; they are not those of Article 15(6).
export const IMPORTER_DETAILS_LOCATIONS = Object.freeze(['on_packaging', 'digital_data_carrier', 'accompanying_document']);
// Article 22(2): the retention period of a transfer is 5 years for single-use and 10 years for reusable packaging
// (migration 058). The same two words as `packaging_chain_of_custody.reusability`.
export const CUSTODY_REUSABILITY = Object.freeze(['single_use', 'reusable']);

// ---------------------------------------------------------------------------------------------------
// Errors

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

// A database refusal that a concurrent request or a bypassed pre-check can still produce, translated into the
// stable code the pre-check would have raised. Anything not listed here is rethrown unchanged and surfaces as
// INTERNAL_ERROR, which is the right answer for a fault nobody anticipated.
const UNIQUE_VIOLATIONS = new Map([
  ['economic_operators_external_identifier', ['OPERATOR_EXTERNAL_IDENTIFIER_EXISTS', 'An operator with this external identifier already exists.']],
  ['economic_operators_supplier', ['OPERATOR_SUPPLIER_ALREADY_LINKED', 'This supplier is already linked to another operator.']],
  ['economic_operator_roles_pkey', ['OPERATOR_ROLE_ALREADY_ASSIGNED', 'The operator already holds this role.']],
  ['authorised_representative_mandates_unique_start', ['OPERATOR_MANDATE_EXISTS', 'A mandate between these two operators starting on this date already exists.']],
  ['packaging_operators_unique_period', ['PACKAGING_OPERATOR_EXISTS', 'This operator is already linked to the packaging in this role from this date.']],
  ['packaging_chain_of_custody_no_duplicate', ['CUSTODY_TRANSFER_EXISTS', 'This transfer is already recorded.']],
]);

function translateDatabaseError(error) {
  if (error?.code === '23505' && UNIQUE_VIOLATIONS.has(error.constraint)) {
    const [code, message] = UNIQUE_VIOLATIONS.get(error.constraint);
    return fail(code, message, 409);
  }
  if (error?.code === '23514') {
    const text = String(error.message || '');
    if (/postal address/u.test(text)) return fail('OPERATOR_ADDRESS_REQUIRED', 'This role requires a complete postal address.');
    if (/without a written mandate/u.test(text)) return fail('OPERATOR_MANDATE_REQUIRED', 'An authorised representative requires a written mandate.');
    if (/no_manufacturer/u.test(text)) return fail('PACKAGING_MANUFACTURER_REQUIRED', 'The packaging has no manufacturer link that overlaps this period.');
    if (/no_mandate/u.test(text)) return fail('PACKAGING_MANDATE_NOT_COVERING', 'No mandate from the packaging manufacturer covers this period.');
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
// Input reading. Strict by design: an unknown field is refused rather than ignored, because a misspelt field
// that is silently dropped is a compliance record that looks complete and is not.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
// Control characters, and the bidirectional overrides that make a name display as something it is not.
const SINGLE_LINE_FORBIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const MULTI_LINE_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const EARLIEST_DATE = '2000-01-01';
const LATEST_DATE = '2100-12-31';

function readObject(value, field = 'body') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw fail(field === 'body' ? 'REQUEST_BODY_INVALID' : 'OPERATOR_FIELD_INVALID',
      field === 'body' ? 'The request body must be a JSON object.' : `Field "${field}" must be an object.`,
      field === 'body' ? 400 : 422);
  }
  return value;
}

function rejectUnknownFields(input, allowed, scope = '') {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      // The name is echoed so the caller can find the typo; it is bounded and stripped of anything that is not
      // printable ASCII, because it is attacker-controlled text going into a response.
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw fail('OPERATOR_FIELD_UNKNOWN', `Field "${scope}${shown}" is not accepted by this endpoint.`);
    }
  }
}

function readText(input, field, { required = false, max, multiline = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null) {
    if (required) throw fail('OPERATOR_FIELD_REQUIRED', `Field "${field}" is required.`);
    return null;
  }
  if (typeof raw !== 'string') throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" must be text.`);
  const value = raw.normalize('NFC').trim();
  if (value === '') {
    // An empty optional field means "not stated", which is the same as leaving it out.
    if (required) throw fail('OPERATOR_FIELD_REQUIRED', `Field "${field}" is required.`);
    return null;
  }
  if (value.length > max) throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" is longer than ${max} characters.`);
  if ((multiline ? MULTI_LINE_FORBIDDEN : SINGLE_LINE_FORBIDDEN).test(value)) {
    throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" contains characters that are not allowed.`);
  }
  return value;
}

function readDate(input, field, { required = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw fail('OPERATOR_FIELD_REQUIRED', `Field "${field}" is required.`);
    return null;
  }
  if (typeof raw !== 'string' || !ISO_DATE_PATTERN.test(raw)) {
    throw fail('OPERATOR_DATE_INVALID', `Field "${field}" must be a calendar date written YYYY-MM-DD.`);
  }
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next
  // month; comparing the rendering with the input catches both behaviours.
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== raw || raw < EARLIEST_DATE || raw > LATEST_DATE) {
    throw fail('OPERATOR_DATE_INVALID', `Field "${field}" must be a calendar date between ${EARLIEST_DATE} and ${LATEST_DATE}.`);
  }
  return raw;
}

function readPeriod(input) {
  const validFrom = readDate(input, 'validFrom', { required: true });
  const validTo = readDate(input, 'validTo');
  if (validTo !== null && validTo < validFrom) throw fail('OPERATOR_PERIOD_INVALID', 'Field "validTo" must not be earlier than "validFrom".');
  return { validFrom, validTo };
}

function readCountry(input, field) {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') return null;
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  // Shape only. Membership of ISO 3166-1 belongs to a standard that changes; this schema does not carry the list.
  if (!/^[A-Z]{2}$/u.test(value)) throw fail('OPERATOR_COUNTRY_INVALID', `Field "${field}" must be a two-letter country code.`);
  return value;
}

function readUuid(input, field, { required = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw fail('OPERATOR_FIELD_REQUIRED', `Field "${field}" is required.`);
    return null;
  }
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw fail('OPERATOR_ID_INVALID', `Field "${field}" must be an identifier.`);
  return raw.toLowerCase();
}

function readEnum(input, field, allowed, code, { required = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw fail('OPERATOR_FIELD_REQUIRED', `Field "${field}" is required.`);
    return null;
  }
  if (typeof raw !== 'string' || !allowed.includes(raw)) throw fail(code, `Field "${field}" is not one of the permitted values.`);
  return raw;
}

function readEmail(input, field) {
  const value = readText(input, field, { max: 254 });
  if (value !== null && !EMAIL_PATTERN.test(value)) throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" is not an e-mail address.`);
  return value;
}

function readWebsite(input, field) {
  const value = readText(input, field, { max: 2048 });
  if (value === null) return null;
  let url;
  try { url = new URL(value); } catch { throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" is not a web address.`); }
  // http(s) only, no embedded credentials: the value is rendered as a link, and `javascript:` or `user:pass@` in a
  // compliance record is never what was meant.
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" must be an http or https address without credentials.`);
  }
  if (url.href.length > 2048) throw fail('OPERATOR_FIELD_INVALID', `Field "${field}" is longer than 2048 characters.`);
  return url.href;
}

// ---------------------------------------------------------------------------------------------------
// Parsing a request into the values the SQL needs

const OPERATOR_FIELDS = ['legalName', 'registeredTradeName', 'trademark', 'address', 'contactEmail', 'websiteUrl',
  'producerRegistryNumber', 'producerRegistryCountry', 'externalIdentifier', 'supplierId'];
const ADDRESS_FIELDS = ['line', 'postalCode', 'city', 'countryCode'];

function parseOperator(body) {
  const input = readObject(body);
  rejectUnknownFields(input, OPERATOR_FIELDS);
  const operator = {
    legalName: readText(input, 'legalName', { required: true, max: 300 }),
    registeredTradeName: readText(input, 'registeredTradeName', { max: 300 }),
    trademark: readText(input, 'trademark', { max: 300 }),
    contactEmail: readEmail(input, 'contactEmail'),
    websiteUrl: readWebsite(input, 'websiteUrl'),
    producerRegistryNumber: readText(input, 'producerRegistryNumber', { max: 128 }),
    producerRegistryCountry: readCountry(input, 'producerRegistryCountry'),
    externalIdentifier: readText(input, 'externalIdentifier', { max: 128 }),
    supplierId: readText(input, 'supplierId', { max: 256 }),
    address: null,
  };

  // A postal address is whole or absent. Half an address is the one shape that looks filled in and is useless.
  if (input.address !== undefined && input.address !== null) {
    const address = readObject(input.address, 'address');
    rejectUnknownFields(address, ADDRESS_FIELDS, 'address.');
    const line = readText(address, 'line', { max: 300 });
    const postalCode = readText(address, 'postalCode', { max: 32 });
    const city = readText(address, 'city', { max: 120 });
    const countryCode = readCountry(address, 'countryCode');
    const present = [line, city, countryCode].filter((part) => part !== null).length;
    if (present !== 0 && present !== 3) throw fail('OPERATOR_ADDRESS_INCOMPLETE', 'A postal address needs a line, a city and a country code together.');
    if (present === 0 && postalCode !== null) throw fail('OPERATOR_ADDRESS_INCOMPLETE', 'A postal code without the rest of the address is not an address.');
    if (present === 3) operator.address = { line, postalCode, city, countryCode };
  }

  // The register is national, so a number travels with the State that issued it. No format is checked: see the header.
  if ((operator.producerRegistryNumber === null) !== (operator.producerRegistryCountry === null)) {
    throw fail('OPERATOR_REGISTRY_INCOMPLETE', 'A producer registry number and the country of its register are given together.');
  }
  return operator;
}

function readOptionalBoolean(input, name) {
  const value = input[name];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw fail('OPERATOR_FIELD_INVALID', `Field "${name}" must be true, false or null.`);
  return value;
}

const MANDATE_FIELDS = ['representedOperatorId', 'scope', 'writtenMandateReference', 'validFrom', 'validTo', 'excludesReservedTasks'];

function parseMandate(value) {
  const input = readObject(value, 'mandate');
  rejectUnknownFields(input, MANDATE_FIELDS, 'mandate.');
  return {
    representedOperatorId: readUuid(input, 'representedOperatorId', { required: true }),
    // Free text on purpose: the Regulation leaves the allocation of tasks to the mandate itself.
    scope: readText(input, 'scope', { required: true, max: 2000, multiline: true }),
    writtenMandateReference: readText(input, 'writtenMandateReference', { required: true, max: 500 }),
    ...readPeriod(input),
    // Article 17(2), last subparagraph. Optional, and null when not stated: never turned into an answer.
    excludesReservedTasks: readOptionalBoolean(input, 'excludesReservedTasks'),
  };
}

const ROLE_FIELDS = ['role', 'mandate'];

function parseRoleAssignment(body) {
  const input = readObject(body);
  rejectUnknownFields(input, ROLE_FIELDS);
  const role = readEnum(input, 'role', OPERATOR_ROLES, 'OPERATOR_ROLE_INVALID', { required: true });
  const mandate = input.mandate === undefined || input.mandate === null ? null : parseMandate(input.mandate);
  if (role === 'authorised_representative' && mandate === null) {
    throw fail('OPERATOR_MANDATE_REQUIRED', 'An authorised representative requires a written mandate (Article 17).');
  }
  if (role !== 'authorised_representative' && mandate !== null) {
    throw fail('OPERATOR_MANDATE_NOT_APPLICABLE', 'Only an authorised representative holds a mandate.');
  }
  return { role, mandate };
}

const LINK_FIELDS = ['operatorId', 'role', 'validFrom', 'validTo', 'designationBasis', 'typeNumber', 'batchNumber', 'serialNumber', 'manufacturerDetailsLocation', 'importerDetailsLocation'];

function parseLink(body) {
  const input = readObject(body);
  rejectUnknownFields(input, LINK_FIELDS);
  const link = {
    operatorId: readUuid(input, 'operatorId', { required: true }),
    role: readEnum(input, 'role', OPERATOR_ROLES, 'OPERATOR_ROLE_INVALID', { required: true }),
    ...readPeriod(input),
    designationBasis: readEnum(input, 'designationBasis', DESIGNATION_BASES, 'OPERATOR_FIELD_INVALID'),
    typeNumber: readText(input, 'typeNumber', { max: 128 }),
    batchNumber: readText(input, 'batchNumber', { max: 128 }),
    serialNumber: readText(input, 'serialNumber', { max: 128 }),
    manufacturerDetailsLocation: readEnum(input, 'manufacturerDetailsLocation', MANUFACTURER_DETAILS_LOCATIONS, 'OPERATOR_FIELD_INVALID'),
    importerDetailsLocation: readEnum(input, 'importerDetailsLocation', IMPORTER_DETAILS_LOCATIONS, 'OPERATOR_FIELD_INVALID'),
  };
  // Article 15(5) and 15(6) are the manufacturer's duties; the same columns on another role would be a statement
  // nobody is bound by. Refused here and by a CHECK in the table.
  const marking = [link.designationBasis, link.typeNumber, link.batchNumber, link.serialNumber, link.manufacturerDetailsLocation];
  if (link.role !== 'manufacturer' && marking.some((part) => part !== null)) {
    throw fail('PACKAGING_OPERATOR_FIELD_NOT_APPLICABLE', 'Identification numbers, the location of the manufacturer details and a designation basis belong to the manufacturer role only.');
  }
  if (link.role !== 'importer' && link.importerDetailsLocation !== null) {
    throw fail('PACKAGING_OPERATOR_IMPORTER_FIELD_NOT_APPLICABLE', 'The location of the importer details belongs to the importer role only (Article 18(3)).');
  }
  return link;
}

const CUSTODY_FIELDS = ['fromOperatorId', 'toOperatorId', 'transferredOn', 'documentReference', 'reusability'];

function parseTransfer(body) {
  const input = readObject(body);
  rejectUnknownFields(input, CUSTODY_FIELDS);
  const transfer = {
    fromOperatorId: readUuid(input, 'fromOperatorId', { required: true }),
    toOperatorId: readUuid(input, 'toOperatorId', { required: true }),
    transferredOn: readDate(input, 'transferredOn', { required: true }),
    documentReference: readText(input, 'documentReference', { max: 200 }),
    // null = not stated: the application then takes the operator's own statement on the packaging (`packaging.reusable`).
    reusability: readEnum(input, 'reusability', CUSTODY_REUSABILITY, 'OPERATOR_FIELD_INVALID'),
  };
  if (transfer.fromOperatorId === transfer.toOperatorId) {
    throw fail('CUSTODY_PARTIES_IDENTICAL', 'A transfer is between two different operators.');
  }
  return transfer;
}

// ---------------------------------------------------------------------------------------------------
// Presentation. Dates are selected as text (`::text`): the driver renders a `date` through a local-time `Date`
// and a conversion back to a string can land on the neighbouring day depending on the host's time zone.

const OPERATOR_COLUMNS = `o.id, o.legal_name, o.registered_trade_name, o.trademark, o.address_line, o.postal_code, o.city,
  o.country_code, o.contact_email, o.website_url, o.producer_registry_number, o.producer_registry_country,
  o.external_identifier, o.supplier_id, o.created_at`;

function operatorDto(row, roles, mandates) {
  return {
    id: row.id,
    legalName: row.legal_name,
    registeredTradeName: row.registered_trade_name,
    trademark: row.trademark,
    address: row.address_line === null ? null : {
      line: row.address_line, postalCode: row.postal_code, city: row.city, countryCode: row.country_code,
    },
    contactEmail: row.contact_email,
    websiteUrl: row.website_url,
    producerRegistry: row.producer_registry_number === null ? null : {
      number: row.producer_registry_number, country: row.producer_registry_country,
    },
    externalIdentifier: row.external_identifier,
    supplierId: row.supplier_id,
    roles,
    mandates,
    createdAt: row.created_at,
  };
}

function mandateDto(row) {
  return {
    id: row.id,
    representedOperatorId: row.represented_operator_id,
    representedOperatorName: row.represented_name,
    representativeOperatorId: row.representative_operator_id,
    representativeOperatorName: row.representative_name,
    scope: row.scope,
    writtenMandateReference: row.written_mandate_reference,
    excludesReservedTasks: row.excludes_reserved_tasks ?? null,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    createdAt: row.created_at,
  };
}

// The operators with these identifiers, in the order asked for, with their roles and every mandate they are a
// party to. Three queries for a page instead of one per row.
async function loadOperators(client, tenantId, ids) {
  if (ids.length === 0) return [];
  const operators = await client.query(
    `SELECT ${OPERATOR_COLUMNS} FROM economic_operators o WHERE o.tenant_id = $1 AND o.id = ANY($2::uuid[])`,
    [tenantId, ids],
  );
  const roles = await client.query(
    'SELECT operator_id, role FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[]) ORDER BY role',
    [tenantId, ids],
  );
  const mandates = await client.query(
    `SELECT m.id, m.represented_operator_id, ro.legal_name AS represented_name, m.representative_operator_id,
            re.legal_name AS representative_name, m.scope, m.written_mandate_reference, m.excludes_reserved_tasks,
            m.valid_from::text AS valid_from, m.valid_to::text AS valid_to, m.created_at
       FROM authorised_representative_mandates m
       JOIN economic_operators ro ON ro.tenant_id = m.tenant_id AND ro.id = m.represented_operator_id
       JOIN economic_operators re ON re.tenant_id = m.tenant_id AND re.id = m.representative_operator_id
      WHERE m.tenant_id = $1 AND (m.represented_operator_id = ANY($2::uuid[]) OR m.representative_operator_id = ANY($2::uuid[]))
      ORDER BY m.valid_from, m.id`,
    [tenantId, ids],
  );
  const byId = new Map(operators.rows.map((row) => [row.id, row]));
  return ids.filter((id) => byId.has(id)).map((id) => operatorDto(
    byId.get(id),
    roles.rows.filter((row) => row.operator_id === id).map((row) => row.role),
    mandates.rows.filter((row) => row.represented_operator_id === id || row.representative_operator_id === id).map(mandateDto),
  ));
}

// ---------------------------------------------------------------------------------------------------
// Operators

export async function createEconomicOperator(pool, identity, body) {
  const input = parseOperator(body);
  return writeTransaction(pool, identity, async (client) => {
    if (input.supplierId !== null) {
      const supplier = await client.query('SELECT 1 FROM suppliers WHERE tenant_id = $1 AND id = $2', [identity.tenantId, input.supplierId]);
      if (!supplier.rowCount) throw notFound();
    }
    const id = randomUUID();
    const address = input.address;
    await client.query(
      `INSERT INTO economic_operators (tenant_id, id, legal_name, registered_trade_name, trademark, address_line, postal_code, city,
                                       country_code, contact_email, website_url, producer_registry_number, producer_registry_country,
                                       external_identifier, supplier_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [identity.tenantId, id, input.legalName, input.registeredTradeName, input.trademark,
        address?.line ?? null, address?.postalCode ?? null, address?.city ?? null, address?.countryCode ?? null,
        input.contactEmail, input.websiteUrl, input.producerRegistryNumber, input.producerRegistryCountry,
        input.externalIdentifier, input.supplierId, identity.actorId],
    );
    await appendAudit(client, {
      action: 'economic_operator.created', entityType: 'economic_operator', entityId: id,
      payload: { operatorId: id, hasPostalAddress: address !== null, hasProducerRegistryNumber: input.producerRegistryNumber !== null, supplierId: input.supplierId },
    });
    return (await loadOperators(client, identity.tenantId, [id]))[0];
  });
}

export async function listEconomicOperators(pool, identity, { limit, offset, role = undefined }) {
  const roleFilter = role === undefined || role === null || role === ''
    ? null
    : readEnum({ role: Array.isArray(role) ? role[0] : role }, 'role', OPERATOR_ROLES, 'OPERATOR_ROLE_INVALID');
  return withTenantTransaction(pool, identity, async (client) => {
    const parameters = [identity.tenantId];
    let where = 'o.tenant_id = $1';
    if (roleFilter !== null) {
      parameters.push(roleFilter);
      where += ` AND EXISTS (SELECT 1 FROM economic_operator_roles r WHERE r.tenant_id = o.tenant_id AND r.operator_id = o.id AND r.role = $${parameters.length})`;
    }
    parameters.push(limit + 1, offset);
    // One row past `limit`, so `hasMore` comes from this query rather than from a second count(*).
    const page = await client.query(
      `SELECT o.id FROM economic_operators o WHERE ${where} ORDER BY o.legal_name, o.id LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
      parameters,
    );
    const hasMore = page.rows.length > limit;
    const items = await loadOperators(client, identity.tenantId, page.rows.slice(0, limit).map((row) => row.id));
    return { items, limit, offset, hasMore };
  });
}

// ---------------------------------------------------------------------------------------------------
// Roles and mandates

async function insertMandate(client, identity, representativeId, mandate) {
  if (mandate.representedOperatorId === representativeId) {
    throw fail('OPERATOR_MANDATE_SELF', 'An operator cannot be its own authorised representative.');
  }
  const represented = await client.query(
    'SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [identity.tenantId, mandate.representedOperatorId],
  );
  if (!represented.rowCount) throw notFound();
  // Article 17 is the manufacturer's act. The composite foreign key says the same; this gives it a code.
  const manufacturer = await client.query(
    `SELECT 1 FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2 AND role = 'manufacturer'`,
    [identity.tenantId, mandate.representedOperatorId],
  );
  if (!manufacturer.rowCount) {
    throw fail('OPERATOR_MANDATE_REPRESENTED_NOT_MANUFACTURER', 'A mandate is given by a manufacturer: the represented operator does not hold that role.');
  }
  const mandateId = randomUUID();
  await client.query(
    `INSERT INTO authorised_representative_mandates (tenant_id, id, represented_operator_id, representative_operator_id, scope,
                                                     written_mandate_reference, valid_from, valid_to, created_by, excludes_reserved_tasks)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10)`,
    [identity.tenantId, mandateId, mandate.representedOperatorId, representativeId, mandate.scope,
      mandate.writtenMandateReference, mandate.validFrom, mandate.validTo, identity.actorId, mandate.excludesReservedTasks],
  );
  await appendAudit(client, {
    action: 'economic_operator.mandate_recorded', entityType: 'economic_operator', entityId: representativeId,
    payload: {
      mandateId, representedOperatorId: mandate.representedOperatorId, representativeOperatorId: representativeId,
      validFrom: mandate.validFrom, validTo: mandate.validTo, writtenMandateReference: mandate.writtenMandateReference,
      excludesReservedTasks: mandate.excludesReservedTasks,
    },
  });
  return mandateId;
}

async function readOperatorAddress(client, tenantId, operatorId) {
  const selected = await client.query(
    'SELECT address_line, city, country_code FROM economic_operators WHERE tenant_id = $1 AND id = $2',
    [tenantId, operatorId],
  );
  if (!selected.rowCount) throw notFound();
  return selected.rows[0];
}

export async function assignOperatorRole(pool, identity, operatorId, body) {
  const input = parseRoleAssignment(body);
  return writeTransaction(pool, identity, async (client) => {
    const operator = await readOperatorAddress(client, identity.tenantId, operatorId);
    const held = await client.query('SELECT role FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2', [identity.tenantId, operatorId]);
    if (held.rows.some((row) => row.role === input.role)) {
      throw fail('OPERATOR_ROLE_ALREADY_ASSIGNED', 'The operator already holds this role.', 409);
    }
    const hasAddress = operator.address_line !== null && operator.city !== null && operator.country_code !== null;
    if (ADDRESS_REQUIRED_ROLES.includes(input.role) && !hasAddress) {
      throw fail('OPERATOR_ADDRESS_REQUIRED', `The role ${input.role} requires a complete postal address on the operator.`);
    }
    await client.query(
      'INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)',
      [identity.tenantId, operatorId, input.role, identity.actorId],
    );
    await appendAudit(client, {
      action: 'economic_operator.role_assigned', entityType: 'economic_operator', entityId: operatorId,
      payload: { operatorId, role: input.role },
    });
    // The mandate is written in the same transaction as the role it justifies. The role row must exist first (the
    // mandate references it), and a deferred trigger refuses to commit a representative who has none.
    if (input.mandate !== null) await insertMandate(client, identity, operatorId, input.mandate);
    return (await loadOperators(client, identity.tenantId, [operatorId]))[0];
  });
}

// A further mandate for an operator that already represents someone: a representative may act for several
// manufacturers, each under its own written mandate.
export async function recordMandate(pool, identity, operatorId, body) {
  const input = readObject(body);
  rejectUnknownFields(input, MANDATE_FIELDS);
  const mandate = parseMandate(input);
  return writeTransaction(pool, identity, async (client) => {
    await readOperatorAddress(client, identity.tenantId, operatorId);
    const representative = await client.query(
      `SELECT 1 FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2 AND role = 'authorised_representative'`,
      [identity.tenantId, operatorId],
    );
    if (!representative.rowCount) {
      throw fail('OPERATOR_ROLE_NOT_HELD', 'The operator does not hold the role authorised_representative.');
    }
    await insertMandate(client, identity, operatorId, mandate);
    return (await loadOperators(client, identity.tenantId, [operatorId]))[0];
  });
}

// ---------------------------------------------------------------------------------------------------
// Packaging links

function linkDto(row) {
  return {
    id: row.id,
    packagingId: row.packaging_id,
    operatorId: row.operator_id,
    operatorName: row.legal_name,
    role: row.role,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    // Present on a manufacturer link only; null elsewhere, where the table refuses them.
    marking: row.role === 'manufacturer' ? {
      designationBasis: row.designation_basis,
      typeNumber: row.type_number,
      batchNumber: row.batch_number,
      serialNumber: row.serial_number,
      manufacturerDetailsLocation: row.manufacturer_details_location,
    } : null,
    // Article 18(3); null on every other role, and on an importer link that does not state it.
    importerDetailsLocation: row.importer_details_location ?? null,
    createdAt: row.created_at,
  };
}

const LINK_COLUMNS = `p.id, p.packaging_id, p.operator_id, o.legal_name, p.role, p.valid_from::text AS valid_from,
  p.valid_to::text AS valid_to, p.designation_basis, p.type_number, p.batch_number, p.serial_number,
  p.manufacturer_details_location, p.importer_details_location, p.created_at`;

async function requirePackaging(client, tenantId, packagingId, { columns = '1' } = {}) {
  const found = await client.query(`SELECT ${columns} FROM packaging WHERE tenant_id = $1 AND id = $2`, [tenantId, packagingId]);
  if (!found.rowCount) throw notFound();
  return found.rows[0];
}

export async function linkPackagingOperator(pool, identity, packagingId, body) {
  const input = parseLink(body);
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const operator = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [identity.tenantId, input.operatorId]);
    if (!operator.rowCount) throw notFound();
    const held = (await client.query(
      'SELECT role FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2', [identity.tenantId, input.operatorId],
    )).rows.map((row) => row.role);
    if (!held.includes(input.role)) {
      throw fail('OPERATOR_ROLE_NOT_HELD', `The operator does not hold the role ${input.role}; assign it first.`);
    }
    // Article 21: only a party that is also an importer or a distributor can be treated as the manufacturer of
    // the packaging it trades. A basis on any other party would describe nothing.
    if (input.designationBasis !== null && !held.includes('importer') && !held.includes('distributor')) {
      throw fail('PACKAGING_DESIGNATION_BASIS_UNSUPPORTED', 'A designation basis applies to an importer or distributor treated as the manufacturer (Article 21).');
    }
    // One function answers "does a mandate from this packaging's manufacturer cover this period" for this check and
    // for the trigger, so the two cannot disagree. NULL means covered, otherwise the reason.
    if (input.role === 'authorised_representative') {
      const gap = (await client.query(
        'SELECT packaging_representation_gap($1::uuid, $2, $3::uuid, $4::date, $5::date) AS gap',
        [identity.tenantId, packagingId, input.operatorId, input.validFrom, input.validTo],
      )).rows[0].gap;
      if (gap === 'no_manufacturer') {
        throw fail('PACKAGING_MANUFACTURER_REQUIRED', 'The packaging has no manufacturer link that overlaps this period, so there is nobody to represent.');
      }
      if (gap === 'no_mandate') {
        throw fail('PACKAGING_MANDATE_NOT_COVERING', 'No mandate from the manufacturer of this packaging covers the whole period of this link.');
      }
    }
    const linkId = randomUUID();
    await client.query(
      `INSERT INTO packaging_operators (tenant_id, id, packaging_id, operator_id, role, valid_from, valid_to, designation_basis,
                                        type_number, batch_number, serial_number, manufacturer_details_location, importer_details_location, created_by)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14)`,
      [identity.tenantId, linkId, packagingId, input.operatorId, input.role, input.validFrom, input.validTo, input.designationBasis,
        input.typeNumber, input.batchNumber, input.serialNumber, input.manufacturerDetailsLocation, input.importerDetailsLocation, identity.actorId],
    );
    await appendAudit(client, {
      action: 'packaging.operator_linked', entityType: 'packaging_operator', entityId: linkId,
      payload: {
        packagingId, operatorId: input.operatorId, role: input.role, validFrom: input.validFrom, validTo: input.validTo,
        designationBasis: input.designationBasis, hasIdentification: [input.typeNumber, input.batchNumber, input.serialNumber].some((part) => part !== null),
        manufacturerDetailsLocation: input.manufacturerDetailsLocation, importerDetailsLocation: input.importerDetailsLocation,
      },
    });
    const stored = await client.query(
      `SELECT ${LINK_COLUMNS} FROM packaging_operators p JOIN economic_operators o ON o.tenant_id = p.tenant_id AND o.id = p.operator_id
        WHERE p.tenant_id = $1 AND p.id = $2`,
      [identity.tenantId, linkId],
    );
    return linkDto(stored.rows[0]);
  });
}

export async function listPackagingOperators(pool, identity, packagingId, { limit, offset, role = undefined }) {
  const roleFilter = role === undefined || role === null || role === ''
    ? null
    : readEnum({ role: Array.isArray(role) ? role[0] : role }, 'role', OPERATOR_ROLES, 'OPERATOR_ROLE_INVALID');
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const parameters = [identity.tenantId, packagingId];
    let where = 'p.tenant_id = $1 AND p.packaging_id = $2';
    if (roleFilter !== null) { parameters.push(roleFilter); where += ` AND p.role = $${parameters.length}`; }
    parameters.push(limit + 1, offset);
    const result = await client.query(
      `SELECT ${LINK_COLUMNS} FROM packaging_operators p JOIN economic_operators o ON o.tenant_id = p.tenant_id AND o.id = p.operator_id
        WHERE ${where} ORDER BY p.valid_from, p.role, p.id LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
      parameters,
    );
    return { packagingId, items: result.rows.slice(0, limit).map(linkDto), limit, offset, hasMore: result.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Article 22: from whom, to whom

function transferDto(row) {
  return {
    id: row.id,
    packagingId: row.packaging_id,
    fromOperatorId: row.from_operator_id,
    fromOperatorName: row.from_name,
    toOperatorId: row.to_operator_id,
    toOperatorName: row.to_name,
    transferredOn: row.transferred_on,
    documentReference: row.document_reference,
    // What the retention period depends on, and the date the database computes from it (Article 22(2)). Both are null
    // when reusability is not stated; a date to keep the record until, never a date by which anything is deleted.
    reusability: row.reusability ?? null,
    retainUntil: row.retain_until ?? null,
    createdAt: row.created_at,
  };
}

const TRANSFER_COLUMNS = `c.id, c.packaging_id, c.from_operator_id, f.legal_name AS from_name, c.to_operator_id, t.legal_name AS to_name,
  c.transferred_on::text AS transferred_on, c.document_reference, c.reusability, c.retain_until::text AS retain_until, c.created_at`;
const TRANSFER_JOINS = `FROM packaging_chain_of_custody c
  JOIN economic_operators f ON f.tenant_id = c.tenant_id AND f.id = c.from_operator_id
  JOIN economic_operators t ON t.tenant_id = c.tenant_id AND t.id = c.to_operator_id`;

// How long the records are kept, derived on read from what the packaging says about itself and never stored:
// `packaging.reusable` can be corrected, and a stored date would then disagree with the data it came from. When
// the packaging does not say, the period is unknown and the response says so rather than choosing one.
export function retentionFor(reusable) {
  if (reusable === true) return { years: 10, basis: 'packaging_reusable' };
  if (reusable === false) return { years: 5, basis: 'packaging_not_reusable' };
  return { years: null, basis: 'packaging_reusable_not_stated' };
}

export async function recordChainOfCustody(pool, identity, packagingId, body) {
  const input = parseTransfer(body);
  return writeTransaction(pool, identity, async (client) => {
    const packaging = await requirePackaging(client, identity.tenantId, packagingId, { columns: 'reusable' });
    const parties = await client.query(
      `SELECT o.id, EXISTS (SELECT 1 FROM economic_operator_roles r WHERE r.tenant_id = o.tenant_id AND r.operator_id = o.id) AS has_role
         FROM economic_operators o WHERE o.tenant_id = $1 AND o.id = ANY($2::uuid[])`,
      [identity.tenantId, [input.fromOperatorId, input.toOperatorId]],
    );
    // Both ends must exist in this tenant. A party that belongs to another tenant is not visible here and reads
    // exactly like one that does not exist.
    if (parties.rowCount !== 2) throw notFound();
    // An edge between parties that hold no role is not a supply between economic operators.
    if (parties.rows.some((row) => !row.has_role)) {
      throw fail('CUSTODY_OPERATOR_WITHOUT_ROLE', 'Both parties of a transfer must hold at least one economic operator role.');
    }
    // The packaging's own statement, in the two words the transfer uses. A transfer that contradicts it is refused: one
    // packaging is not single-use on one edge and reusable on the next.
    const stated = packaging.reusable === true ? 'reusable' : packaging.reusable === false ? 'single_use' : null;
    if (input.reusability !== null && stated !== null && input.reusability !== stated) {
      throw fail('CUSTODY_REUSABILITY_CONFLICT', 'Field "reusability" contradicts the reusability stated on the packaging; correct the packaging statement or the transfer.');
    }
    const reusability = input.reusability ?? stated;
    const transferId = randomUUID();
    await client.query(
      `INSERT INTO packaging_chain_of_custody (tenant_id, id, packaging_id, from_operator_id, to_operator_id, transferred_on, document_reference, reusability, created_by)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9)`,
      [identity.tenantId, transferId, packagingId, input.fromOperatorId, input.toOperatorId, input.transferredOn, input.documentReference, reusability, identity.actorId],
    );
    await appendAudit(client, {
      action: 'packaging.custody_recorded', entityType: 'packaging_custody_event', entityId: transferId,
      payload: {
        packagingId, fromOperatorId: input.fromOperatorId, toOperatorId: input.toOperatorId,
        transferredOn: input.transferredOn, hasDocumentReference: input.documentReference !== null, reusability,
      },
    });
    const stored = await client.query(`SELECT ${TRANSFER_COLUMNS} ${TRANSFER_JOINS} WHERE c.tenant_id = $1 AND c.id = $2`, [identity.tenantId, transferId]);
    return { ...transferDto(stored.rows[0]), retention: retentionFor(packaging.reusable) };
  });
}

// The chain of one packaging, newest-last. With `operatorId` it answers the question Article 22 puts to a single
// operator: the transfers that ended at it (whom it acquired from) and the transfers that started from it (whom
// it supplied).
export async function listChainOfCustody(pool, identity, packagingId, { limit, offset, operatorId = undefined }) {
  const filter = operatorId === undefined || operatorId === null || operatorId === ''
    ? null
    : readUuid({ operatorId: Array.isArray(operatorId) ? operatorId[0] : operatorId }, 'operatorId');
  return withTenantTransaction(pool, identity, async (client) => {
    const packaging = await requirePackaging(client, identity.tenantId, packagingId, { columns: 'reusable' });
    const parameters = [identity.tenantId, packagingId];
    let where = 'c.tenant_id = $1 AND c.packaging_id = $2';
    if (filter !== null) { parameters.push(filter); where += ` AND (c.from_operator_id = $${parameters.length} OR c.to_operator_id = $${parameters.length})`; }
    parameters.push(limit + 1, offset);
    const result = await client.query(
      `SELECT ${TRANSFER_COLUMNS} ${TRANSFER_JOINS} WHERE ${where} ORDER BY c.transferred_on, c.id LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
      parameters,
    );
    const items = result.rows.slice(0, limit).map(transferDto);
    const response = {
      packagingId, items, limit, offset, hasMore: result.rows.length > limit, retention: retentionFor(packaging.reusable),
    };
    if (filter !== null) {
      response.operatorId = filter;
      response.acquiredFrom = items.filter((item) => item.toOperatorId === filter);
      response.suppliedTo = items.filter((item) => item.fromOperatorId === filter);
    }
    return response;
  });
}

// The refusal for PUT and DELETE on the chain of custody. It RETURNS the error and the route throws it. The runtime role
// holds no UPDATE and no DELETE on the table (migration 045); a transfer is recorded once.
export function rejectCustodyRewrite() {
  return fail('CUSTODY_RECORD_IMMUTABLE', 'A recorded transfer is not changed or removed.', 405);
}
