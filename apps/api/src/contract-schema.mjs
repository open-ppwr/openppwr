// SPDX-License-Identifier: Apache-2.0
//
// The JSON Schema subset the `/v2` route contracts are written in, and a validator for exactly that subset.
//
// Why a subset and not the whole of JSON Schema. A contract is useful only if what it says is what is checked. A
// full validator would accept keywords (`$ref`, `if/then`, `patternProperties`, ...) that the generated
// OpenAPI document and the test helper would then have to interpret identically; any difference between the two
// is a contract that says one thing and a test that checks another. The subset below is small enough that the
// validator, the strictness check and the document generator agree by construction, and a schema written outside
// it is refused when the contract is defined, not discovered later.
//
// The strictness rule: an object schema with named properties must close itself (`additionalProperties: false`)
// and name every property it allows. A response gaining a field the contract does not list, or losing a field it
// does, is a contract violation in both directions.

export const SCHEMA_KEYWORDS = Object.freeze([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'format', 'minLength',
  'maxLength', 'pattern', 'minimum', 'maximum', 'minItems', 'maxItems', 'uniqueItems', 'oneOf', 'anyOf',
  'description', 'title', 'default', 'examples',
]);
export const SCHEMA_TYPES = Object.freeze(['string', 'integer', 'number', 'boolean', 'object', 'array', 'null']);
export const SCHEMA_FORMATS = Object.freeze(['uuid', 'date', 'date-time', 'email', 'uri']);

const FORMAT_CHECKS = Object.freeze({
  uuid: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value),
  date: (value) => /^\d{4}-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value),
  'date-time': (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/u.test(value) && !Number.isNaN(Date.parse(value)),
  email: (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value) && value.length <= 254,
  uri: (value) => { try { return Boolean(new URL(value)); } catch { return false; } },
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const typesOf = (schema) => (Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type]);

function typeMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'object': return isPlainObject(value);
    case 'array': return Array.isArray(value);
    case 'null': return value === null;
    default: return false;
  }
}

// Reports why a schema is not in the subset or is not closed. An empty list means the schema may be used in a contract.
export function schemaProblems(schema, at = '$') {
  const problems = [];
  if (!isPlainObject(schema)) return [`${at}: a schema must be an object`];
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.includes(key)) problems.push(`${at}: keyword "${key}" is outside the supported subset`);
  }
  const types = typesOf(schema);
  const composite = Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf);
  if (types.length === 0 && schema.enum === undefined && schema.const === undefined && !composite) {
    problems.push(`${at}: a schema needs "type", "enum", "const", "oneOf" or "anyOf"`);
  }
  for (const type of types) if (!SCHEMA_TYPES.includes(type)) problems.push(`${at}: unknown type "${type}"`);
  if (schema.format !== undefined && !SCHEMA_FORMATS.includes(schema.format)) problems.push(`${at}: unknown format "${schema.format}"`);
  if (types.includes('object')) {
    if (schema.properties !== undefined && !isPlainObject(schema.properties)) problems.push(`${at}: "properties" must be an object`);
    const additional = schema.additionalProperties;
    if (schema.properties !== undefined && additional !== false) problems.push(`${at}: an object with named properties must set additionalProperties to false`);
    if (schema.properties === undefined && additional === undefined) problems.push(`${at}: an object without properties must describe its values with additionalProperties`);
    if (additional !== undefined && additional !== false && additional !== true) problems.push(...schemaProblems(additional, `${at}.additionalProperties`));
    if (additional === true) problems.push(`${at}: additionalProperties true accepts anything; describe the values`);
    for (const name of schema.required ?? []) {
      if (!isPlainObject(schema.properties) || !(name in schema.properties)) problems.push(`${at}: required property "${name}" is not declared`);
    }
    for (const [name, child] of Object.entries(schema.properties ?? {})) problems.push(...schemaProblems(child, `${at}.${name}`));
  }
  if (types.includes('array')) {
    if (schema.items === undefined) problems.push(`${at}: an array schema needs "items"`);
    else problems.push(...schemaProblems(schema.items, `${at}[]`));
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (schema[key] === undefined) continue;
    if (!Array.isArray(schema[key]) || schema[key].length < 2) problems.push(`${at}: "${key}" needs at least two alternatives`);
    else schema[key].forEach((child, index) => problems.push(...schemaProblems(child, `${at}.${key}[${index}]`)));
  }
  if (schema.pattern !== undefined) {
    try { new RegExp(schema.pattern, 'u'); } catch { problems.push(`${at}: pattern is not a valid expression`); }
  }
  return problems;
}

// Validates `value` against `schema`; returns the list of violations (empty when it conforms). Never throws on data.
export function validateAgainstSchema(schema, value, at = '$') {
  const errors = [];
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${at}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum !== undefined && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) errors.push(`${at}: must be one of ${JSON.stringify(schema.enum)}`);
  const types = typesOf(schema);
  if (types.length > 0 && !types.some((type) => typeMatches(type, value))) {
    errors.push(`${at}: expected ${types.join(' or ')}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`);
    return errors;
  }
  if (Array.isArray(schema.oneOf)) {
    const matching = schema.oneOf.filter((alternative) => validateAgainstSchema(alternative, value, at).length === 0).length;
    if (matching !== 1) errors.push(`${at}: must match exactly one alternative, matched ${matching}`);
  }
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((alternative) => validateAgainstSchema(alternative, value, at).length === 0)) {
    errors.push(`${at}: must match at least one alternative`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
    if (schema.format !== undefined && !FORMAT_CHECKS[schema.format](value)) errors.push(`${at}: not a valid ${schema.format}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) errors.push(`${at}: items are not unique`);
    if (schema.items !== undefined) value.forEach((item, index) => errors.push(...validateAgainstSchema(schema.items, item, `${at}[${index}]`)));
  }
  if (isPlainObject(value)) {
    const properties = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!(name in value)) errors.push(`${at}.${name}: required property is missing`);
    for (const [name, child] of Object.entries(value)) {
      if (name in properties) errors.push(...validateAgainstSchema(properties[name], child, `${at}.${name}`));
      else if (schema.additionalProperties === false) errors.push(`${at}.${name}: property is not in the contract`);
      else if (isPlainObject(schema.additionalProperties)) errors.push(...validateAgainstSchema(schema.additionalProperties, child, `${at}.${name}`));
    }
  }
  return errors;
}
