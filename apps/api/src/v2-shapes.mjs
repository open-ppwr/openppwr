// SPDX-License-Identifier: Apache-2.0
//
// Closed JSON Schemas of the `/v2` contract, and the builders the routes mirrored from `/v1` use to state theirs.
//
// Two sources of shape, and no third:
//   * an append-only register (`append-only-register.mjs`) describes itself (`register.shape`): the schema of one entry is
//     built from that description, so a field added to a register is a field of the contract in the same commit and a field
//     the description does not name cannot be in an answer;
//   * every other route states its answer here or in `v2-mirror-routes.mjs`, written from the code that builds the answer.
// Every object is closed (`additionalProperties: false`) and names every property it allows; `defineRouteContract`
// refuses a schema that is not (see `contract-schema.mjs`).

export const UUID = Object.freeze({ type: 'string', format: 'uuid' });
export const TEXT_ID = Object.freeze({ type: 'string', minLength: 1, maxLength: 256 });
export const TIMESTAMP = Object.freeze({ type: 'string', format: 'date-time' });
export const NULLABLE_TIMESTAMP = Object.freeze({ type: ['string', 'null'], format: 'date-time' });
export const DAY = Object.freeze({ type: 'string', format: 'date' });
export const COUNTRY_CODE = Object.freeze({ type: 'string', pattern: '^[A-Z]{2}$' });

export const text = (maxLength = 4000, { nullable = false, minLength = 0 } = {}) => ({ type: nullable ? ['string', 'null'] : 'string', minLength, maxLength });
export const integer = (minimum, maximum, { nullable = false } = {}) => ({ type: nullable ? ['integer', 'null'] : 'integer', ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) });
export const nullable = (schema) => {
  const types = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  const next = { ...schema, type: [...new Set([...types, 'null'])] };
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) next.enum = [...schema.enum, null];
  return next;
};
export const array = (items, extra = {}) => ({ type: 'array', items, ...extra });
export const enumOf = (values, { nullable: canBeNull = false } = {}) => (canBeNull
  ? { type: ['string', 'null'], enum: [...values, null] }
  : { type: 'string', enum: [...values] });

// A closed object: `required` defaults to every property, because a route that sometimes omits a field says so with
// `optional`, and the default must not be the loose one.
export function closed(properties, { optional = [], description } = {}) {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
    ...(description ? { description } : {}),
  };
}

// An object whose keys are data (a map from a code to a value) and not a fixed list of fields.
export const mapOf = (valueSchema, description) => ({ type: 'object', additionalProperties: valueSchema, ...(description ? { description } : {}) });

export const ERROR_FREE_STATUS_TEXT = 'The status the contract names is the only success status.';

// ---------------------------------------------------------------------------------------------------
// Registers

const camel = (column) => column.replace(/_([a-z0-9])/gu, (_, letter) => letter.toUpperCase());
const UUID_SCOPE_COLUMNS = new Set(['operator_id', 'reuse_system_id', 'assessment_id']);

function fieldSchema(field, { forRequest }) {
  let schema;
  switch (field.type) {
    case 'uuid': schema = { type: 'string', format: 'uuid' }; break;
    case 'country': schema = { type: 'string', pattern: '^[A-Z]{2}$' }; break;
    case 'enum': schema = { type: 'string', enum: [...field.values] }; break;
    case 'boolean': schema = { type: 'boolean' }; break;
    case 'text': schema = { type: 'string', minLength: forRequest ? 0 : 1, maxLength: field.max }; break;
    case 'integer': schema = { type: 'integer', minimum: field.min, maximum: field.max }; break;
    case 'number': schema = { type: 'number', minimum: field.min, maximum: field.max }; break;
    case 'date': schema = { type: 'string', format: 'date' }; break;
    default: throw new Error(`unknown register field type ${field.type}`);
  }
  // Missing data is `null`, never a default (the register's own rule); a request may also leave a field out.
  return nullable(schema);
}

// The schema of one entry of a register as the API answers it: `id`, the scope columns, the fields, the read-only derived
// columns, `supersedesId`, `superseded`, `recordedBy`, `createdAt` (the order of `dto` in the engine).
export function registerEntrySchema(shape) {
  const properties = { id: { ...UUID } };
  for (const column of shape.scopeColumns) properties[camel(column)] = UUID_SCOPE_COLUMNS.has(column) ? { ...UUID } : { ...TEXT_ID };
  for (const field of shape.fields) properties[field.name] = fieldSchema(field, { forRequest: false });
  for (const item of shape.derived) properties[item.name] = { type: ['string', 'null'], maxLength: 256 };
  properties.supersedesId = nullable({ ...UUID });
  properties.superseded = { type: 'boolean' };
  properties.recordedBy = nullable({ ...UUID });
  properties.createdAt = { ...TIMESTAMP };
  for (const [name, extra] of Object.entries(shape.extraProperties ?? {})) properties[name] = extra;
  return closed(properties);
}

// The request body that records an entry: every field the register accepts, each optional (the register refuses a missing
// required one with a code of its own) and nothing else, `tenantId` and `recordedBy` included.
export function registerRequestSchema(shape) {
  const properties = {};
  for (const field of shape.fields) properties[field.name] = fieldSchema(field, { forRequest: true });
  properties.supersedesId = nullable({ ...UUID });
  const required = shape.fields.filter((field) => field.required === true).map((field) => field.name);
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false };
}

// The filters a register's list accepts, plus `current`.
export function registerQueryProperties(shape) {
  const properties = { current: { type: 'string', enum: ['true', 'false'], description: 'true lists only the entries nothing replaces.' } };
  for (const filter of shape.filters) {
    properties[filter.param] = filter.type === 'enum' ? { type: 'string', enum: [...filter.values] }
      : filter.type === 'country' ? { type: 'string', pattern: '^[A-Z]{2}$' }
        : { type: 'string', format: 'uuid' };
  }
  return properties;
}

// The register path names what the register hangs from: `/v1/packaging/:id/x` is a packaging, `/v1/economic-operators/:id/x` an
// operator, and so on. Only used in summaries.
const SUBJECTS = Object.freeze({ packaging: 'packaging', 'economic-operators': 'economic operator', 'reuse-systems': 'reuse system', components: 'component' });
export function describeRegisterPath(path) {
  const segments = path.split('/').filter(Boolean);
  const name = segments.at(-1);
  const subject = segments.length <= 2 ? 'tenant' : (SUBJECTS[segments[1]] ?? segments[1]);
  return { name, subject };
}

const words = (name) => name.replace(/-/gu, ' ');

// The descriptor a register route hands the `/v2` mirror (see `v2-mirror.mjs`). `kind` is `list` or `record`.
export function registerRouteDescriptor(register, { kind, permission, subject, name }) {
  const shape = register.shape;
  const entry = registerEntrySchema(shape);
  if (kind === 'list') {
    return {
      summary: `List the ${words(name)} entries of one ${subject}`,
      permission,
      request: { query: { properties: registerQueryProperties(shape) } },
      paged: { item: entry },
      response: { status: 200 },
      errors: [400, 401, 404, 429],
    };
  }
  return {
    summary: `Record one ${words(name)} entry for one ${subject}; a correction names the entry it replaces in supersedesId`,
    permission,
    request: { body: registerRequestSchema(shape) },
    response: { status: 201, schema: entry },
    errors: [400, 401, 404, 409, 413, 422, 429],
  };
}

// A value the driver hands over as text because it does not fit a JavaScript number: a bigint column (a whole number) or a
// numeric column (a decimal). Both are described as what they are on the wire, so the contract says what `/v1` answers.
export const anyOf = (...schemas) => ({ anyOf: schemas });
export const WHOLE_NUMBER = Object.freeze({ anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]+$' }] });
export const DECIMAL = Object.freeze({ anyOf: [{ type: 'number' }, { type: 'string', pattern: '^-?[0-9]+(\\.[0-9]+)?$' }] });
export const NULLABLE_DECIMAL = Object.freeze({ anyOf: [{ type: 'null' }, { type: 'number' }, { type: 'string', pattern: '^-?[0-9]+(\\.[0-9]+)?$' }] });
