// The kinds of file the one import of `/v2` takes and the one export of `/v2` writes. A kind is the whole of what is
// needed to read a file of it: its name, the permission of the single-row route it stands for, the media type, the size
// limit, and, for a CSV kind, the description of its columns.
//
//   master-data          the catalogue (suppliers, materials, components, packaging with its bill of materials): JSON, the one-row-per-packaging
//                        CSV of /v1/imports (text/csv), or the JSON envelope with one CSV per entity (`files`)
//   market-quantities    quantities of packaging made available per Member State and period, CSV
//   register:<key>       one of the registers of `bulk-registers.mjs`, CSV (the first column is `packaging_id`)
//
// The import and the export read this one list, so a kind that can be written out can be read back, and a kind that can be
// read has a template and an export. A test (`test/import-unified.test.mjs`) holds the two lists equal.
//
// Pure: no database.

import { coerceCsvBody, bulkColumn, packagingColumn } from './prepared-acts-kit.mjs';
import { BULK_REGISTERS, describeBulkRegister } from './bulk-registers.mjs';
import { QUANTITY_SOURCES, QUANTITY_UNITS, eprQuantities } from './epr-registers.mjs';
import { templateCsv } from './bulk-csv.mjs';
import { IMPORT_LIMITS } from './import-limits.mjs';

// The quantity import of `/v1` (`POST /v1/market-quantities/import`) reads the same columns with its own reader. This is the
// description the unified import reads them with: the shared bulk reader and the register's own `record`.
export const QUANTITY_SPEC = Object.freeze({
  key: 'market-quantities',
  title: 'Quantities of packaging made available per Member State and period (Article 44, 45)',
  permission: 'packaging:write',
  columns: Object.freeze([
    packagingColumn,
    bulkColumn('country_code', 'countryCode', 'country', { required: true }),
    bulkColumn('period_start', 'periodStart', 'date', { required: true }),
    bulkColumn('period_end', 'periodEnd', 'date', { required: true }),
    bulkColumn('quantity', 'quantity', 'number', { required: true }),
    bulkColumn('quantity_unit', 'quantityUnit', 'enum', { required: true, values: QUANTITY_UNITS }),
    bulkColumn('source', 'source', 'enum', { required: true, values: QUANTITY_SOURCES }),
    bulkColumn('source_reference', 'sourceReference', 'text'),
    bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    bulkColumn('supersedes_id', 'supersedesId', 'uuid'),
  ]),
  record: (pool, identity, packagingId, body, options) => eprQuantities.record(pool, identity, packagingId, coerceCsvBody(body, { numbers: ['quantity'] }), options),
});

export const CATALOGUE_DOCUMENT_SKELETON = Object.freeze({
  schemaVersion: '1.2', suppliers: [], materials: [], components: [], packaging: [],
});

const csvKind = (kind, spec) => Object.freeze({
  kind, family: 'csv', title: spec.title, permission: spec.permission, contentType: 'text/csv', contentTypes: Object.freeze(['text/csv']), maxBytes: IMPORT_LIMITS.csvMaxBytes, spec,
});

export const IMPORT_KINDS = Object.freeze([
  Object.freeze({
    kind: 'master-data', family: 'document', title: 'Master data: suppliers, materials, components and packaging with its bill of materials',
    // The master data route asks `packaging:write`, and `gap:manage` as well for a file that carries decisions (Article 15(4)).
    permission: 'packaging:write', decidePermission: 'gap:manage', contentType: 'application/json', contentTypes: Object.freeze(['application/json', 'text/csv']), maxBytes: IMPORT_LIMITS.jsonMaxBytes, spec: null,
  }),
  csvKind('market-quantities', QUANTITY_SPEC),
  ...BULK_REGISTERS.map((spec) => csvKind(`register:${spec.key}`, spec)),
]);

const BY_KIND = new Map(IMPORT_KINDS.map((entry) => [entry.kind, entry]));
export const importKind = (kind) => (typeof kind === 'string' ? BY_KIND.get(kind) ?? null : null);
export const KIND_PATTERN = '^(master-data|market-quantities|register:[a-z][a-z0-9-]{1,62})$';

// What a client needs to build a form or a template without hard-coding the columns. No SQL, no function names.
export function describeImportKind(entry) {
  const base = {
    kind: entry.kind, title: entry.title, permission: entry.permission, contentType: entry.contentType,
    maxBytes: entry.maxBytes, maxRows: IMPORT_LIMITS.maxRows, contentTypes: [...entry.contentTypes],
  };
  if (entry.spec === null) return { ...base, columns: [] };
  const described = entry.spec.key === 'market-quantities'
    ? entry.spec.columns.map((item) => ({ name: item.name, type: item.type, required: item.required === true, ...(item.values ? { values: [...item.values] } : {}) }))
    : describeBulkRegister(entry.spec).columns;
  return { ...base, columns: described };
}

// The empty file a person fills in: the header of a CSV kind, the skeleton of the document for the catalogue.
export function templateOf(entry) {
  if (entry.spec === null) return `${JSON.stringify(CATALOGUE_DOCUMENT_SKELETON, null, 2)}\n`;
  return templateCsv({ columns: entry.spec.columns.map((item) => ({ name: item.name })) });
}
