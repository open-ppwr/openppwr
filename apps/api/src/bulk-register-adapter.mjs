// SPDX-License-Identifier: Apache-2.0
//
// The CSV description of a register built with `defineRegister`, derived from the register's own description, so that a
// register is offered for import and exchange export by ONE entry in `bulk-registers.mjs`:
//
//   appendOnlyBulk({ key: 'packaging-marks', title: '...', register: packagingMarks })
//
// What is derived:
//   * the columns: the scope column of the register (`packaging_id`, `operator_id`, `component_id`, or none for a register
//     of the tenant), then one column per field under its database name, then `supersedes_id`;
//   * the types a CSV cell is turned into (boolean, whole number, number), the permitted values of an enumeration, and the
//     references looked up in the caller's tenant before a row is recorded;
//   * the permission: that of the single-row route of the scope (`gap:manage` for an operator, `packaging:write` else). A
//     route that asks something else passes `permission`; `test/bulk-register-adapter.test.mjs` compares the two;
//   * the exchange export: the table of the register, current rows only (`bulk-export-service.mjs`).
//
// Nothing is written here: a row goes to `register.record`, the function of the single-row route.

import { fail } from './append-only-register.mjs';
import { bulkColumn, coerceCsvBody, packagingColumn } from './prepared-acts-kit.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// The tables a field may refer to whose identifier is text; every other one is a uuid.
const TEXT_ID_TABLES = new Set(['packaging', 'components', 'suppliers', 'materials']);
const reference = (table) => ({ ref: table, ...(TEXT_ID_TABLES.has(table) ? { refText: true } : {}) });

const SCOPE_COLUMNS = Object.freeze({
  packaging_id: { column: packagingColumn, permission: 'packaging:write' },
  component_id: { column: bulkColumn('component_id', 'componentId', 'text', { required: true, ...reference('components') }), permission: 'packaging:write' },
  operator_id: { column: bulkColumn('operator_id', 'operatorId', 'uuid', { required: true, ...reference('economic_operators') }), permission: 'gap:manage' },
});

/**
 * @param {object} options
 * @param {string} options.key        the kind is `register:<key>`; small letters and hyphens only (`bulk_import_runs`)
 * @param {string} options.title
 * @param {object} options.register   a register of `defineRegister`
 * @param {string} [options.permission]
 */
export function appendOnlyBulk({ key, title, register, permission = null }) {
  const { table, fields, scopeColumns } = register.shape;
  if (scopeColumns.length > 1) throw new Error(`${table}: a register with ${scopeColumns.length} scope columns has no CSV form`);
  const scope = scopeColumns.length === 0 ? null : SCOPE_COLUMNS[scopeColumns[0]];
  if (scope === undefined) throw new Error(`${table}: no CSV column is described for the scope ${scopeColumns[0]}`);

  const columns = [
    ...(scope === null ? [] : [scope.column]),
    ...fields.map((field) => bulkColumn(field.column, field.name, field.type, {
      ...(field.required === true ? { required: true } : {}),
      ...(field.values ? { values: field.values } : {}),
      ...(field.ref ? reference(field.ref) : {}),
    })),
    bulkColumn('supersedes_id', 'supersedesId', 'uuid'),
  ];
  const namesOf = (...types) => fields.filter((field) => types.includes(field.type)).map((field) => field.name);
  const coerce = { booleans: namesOf('boolean'), integers: namesOf('integer'), numbers: namesOf('number') };

  return Object.freeze({
    key,
    title,
    permission: permission ?? scope?.permission ?? 'packaging:write',
    columns: Object.freeze(columns),
    subjectField: scope === null ? null : scope.column.field,
    exchange: Object.freeze({ table, current: true }),
    record: async (pool, identity, subject, body, options) => {
      // The scope loader hands the value to a uuid column; a value that is none is a row error, not a database error.
      if (scope?.column.type === 'uuid' && !UUID_PATTERN.test(String(subject))) {
        throw fail(`${register.prefix}_FIELD_INVALID`, `Field "${scope.column.field}" must be an identifier.`);
      }
      return register.record(pool, identity, subject, coerceCsvBody(body, coerce), options);
    },
  });
}
