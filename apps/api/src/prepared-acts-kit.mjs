// Small helpers shared by the registers of migrations 093 to 096: the coercion of a CSV row (every cell arrives as text), the
// descriptor of a bulk register, and the standing rows of a packaging as the calculations read them.

import { fail } from './append-only-register.mjs';

const column = (name, field, type, extra = {}) => Object.freeze({ name, field, type, ...extra });
export const bulkColumn = column;
export const packagingColumn = column('packaging_id', 'packagingId', 'text', { required: true, description: 'Identifier of the packaging record, as in the catalogue.' });

const TRUE = new Set(['true', 'yes', '1']);
const FALSE = new Set(['false', 'no', '0']);

/**
 * A CSV cell is text. A register takes JSON types, so the cells named here are turned into booleans, whole numbers or numbers
 * before the register reads them. A cell that does not read as the type is left as it is, and the register refuses it with its
 * own code: the coercion never repairs a value.
 */
export function coerceCsvBody(body, { booleans = [], integers = [], numbers = [] } = {}) {
  const result = { ...body };
  for (const name of booleans) {
    if (typeof result[name] !== 'string') continue;
    const text = result[name].trim().toLowerCase();
    if (TRUE.has(text)) result[name] = true; else if (FALSE.has(text)) result[name] = false;
  }
  for (const name of integers) {
    if (typeof result[name] === 'string' && /^[0-9]{1,15}$/u.test(result[name].trim())) result[name] = Number(result[name].trim());
  }
  for (const name of numbers) {
    if (typeof result[name] === 'string' && /^[0-9]{1,15}(\.[0-9]{1,3})?$/u.test(result[name].trim())) result[name] = Number(result[name].trim());
  }
  return result;
}

// A bulk register spec whose `record` coerces the row first.
export function bulkSpec({ key, title, permission, columns, record, coerce }) {
  return Object.freeze({
    key, title, permission, columns: Object.freeze([packagingColumn, ...columns]),
    record: (pool, identity, packagingId, body, options) => record(pool, identity, packagingId, coerceCsvBody(body, coerce), options),
  });
}

export const componentScope = Object.freeze({
  kind: 'component',
  columns: ['component_id'],
  async load(client, tenantId, componentId) {
    const found = await client.query('SELECT 1 FROM components WHERE tenant_id = $1 AND id = $2', [tenantId, componentId]);
    if (!found.rowCount) throw fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    return { columns: { component_id: componentId } };
  },
});

export const calendarYear = (name = 'calendarYear', column = 'calendar_year') => ({ name, column, type: 'integer', min: 2000, max: 2100, required: true });
