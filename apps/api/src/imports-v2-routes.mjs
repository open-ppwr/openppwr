// HTTP routes of the unified import and the exchange export of version 2.
//
//   registerImportsV2Routes(app, deps)   a `/v2` route module (see `route-modules.mjs`); `ROUTE_CONTRACT` is its contract.
//
//   POST /v2/imports?kind=<kind>&mode=validate|apply   the file is the body (text/csv, or application/json for master-data)
//   GET  /v2/imports                                   the runs, newest first
//   GET  /v2/imports/kinds                             the kinds, their columns, media type and limits
//   GET  /v2/imports/kinds/:kind/template              the empty file of one kind
//   GET  /v2/imports/:id                               one run with the rows it refused
//   GET  /v2/exports                                   the kinds that can be exported
//   GET  /v2/exports/:kind                             the exchange file of one kind: the import takes it back unchanged
//
// A validate run answers 200 with the run, valid or not (`status` is `validated` or `rejected`, `errors` names every bad row).
// An apply run answers 200 with the run when it was recorded (or when the same key and file were recorded before: `replayed`),
// and 422 `IMPORT_REJECTED` when a row was refused; the run that holds the rows is named in the `Location` header, because the
// closed error body of `/v2` carries a code and a message only. The same key with another file is a 409.
//
// The supplier role has no business here and is answered as if the routes did not exist.

import { PAGE_QUERY_SCHEMA, defineRouteContract, pageSchema } from './api-version.mjs';
import { errorMessage, requestLocale } from './error-messages.mjs';
import { masterDataMessage } from './master-data-messages.mjs';
import { EXCHANGE_CSV_KINDS, EXPORT_RESOURCES, exchangeResource, exportMasterData, exportResource, streamBulkExport, streamExchangeExport } from './bulk-export-service.mjs';
import { readExportQuery } from './export-query.mjs';
import { describeMasterDataFiles, masterDataTemplate, MASTER_DATA_FILE_KINDS } from './master-data-csv.mjs';
import { BULK_LIMITS } from './bulk-csv.mjs';
import { IMPORT_KINDS, KIND_PATTERN, describeImportKind, importKind, templateOf } from './import-kinds.mjs';
import { IMPORT_BODY_LIMIT, IMPORT_LIMITS } from './import-limits.mjs';
import { IMPORT_MODES, getRun, listRuns, readErrorPage, readRunPage, runImport } from './import-unified-service.mjs';

const UUID = { type: 'string', format: 'uuid' };
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const ID_PARAMS = closed({ id: UUID }, ['id']);
const KIND_PARAMS = closed({ kind: { type: 'string', pattern: KIND_PATTERN } }, ['kind']);
const STATUSES = ['validated', 'accepted', 'rejected'];

export const ERROR_ITEM_SCHEMA = closed({
  row: { type: ['integer', 'null'], minimum: 1 },
  source: { type: ['string', 'null'], maxLength: 500 },
  column: { type: ['string', 'null'], maxLength: 500 },
  code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' },
  message: { type: 'string', maxLength: 500 },
}, ['row', 'source', 'column', 'code', 'message']);

const FIELD_VALUE = { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 20000 }, { type: 'number' }, { type: 'boolean' }, { type: 'array', maxItems: 1000, items: closed({ packagingId: { type: 'string', maxLength: 128 }, quantity: { type: ['integer', 'string', 'number'] } }, ['packagingId', 'quantity']) }] };
const LINE_VALUE = { anyOf: [{ type: 'null' }, closed({ quantity: { type: ['number', 'string'] }, unit: { type: 'string', maxLength: 32 } }, ['quantity', 'unit'])] };
const COUNT_MAP = (keys) => closed(Object.fromEntries(keys.map((key) => [key, { type: 'integer', minimum: 0 }])), keys);
const DIFFERENCE_ITEM = closed({
  entity: { type: 'string', enum: ['supplier', 'material', 'component', 'packaging', 'bill_of_materials'] }, id: { type: 'string', maxLength: 128 }, action: { type: 'string', maxLength: 32 },
  fields: { type: 'array', maxItems: 100, items: closed({ field: { type: 'string', maxLength: 64 }, before: FIELD_VALUE, after: FIELD_VALUE }, ['field', 'before', 'after']) },
  packagingId: { type: 'string', maxLength: 128 }, version: { type: ['integer', 'string'] }, previousVersion: { type: ['integer', 'string', 'null'] }, previousBomId: { type: ['string', 'null'], maxLength: 128 },
  lineChanges: { type: 'array', maxItems: 5000, items: closed({ componentId: { type: 'string', maxLength: 128 }, change: { type: 'string', enum: ['added', 'changed', 'removed'] }, before: LINE_VALUE, after: LINE_VALUE }, ['componentId', 'change', 'before', 'after']) },
}, ['entity', 'id', 'action']);

// What the file would do: shown by a validate run, kept on the run, and shown again for an accepted one.
export const PREVIEW_SCHEMA = closed({
  counts: { anyOf: [{ type: 'null' }, closed({
    created: COUNT_MAP(['suppliers', 'materials', 'components', 'packaging', 'boms']), updated: COUNT_MAP(['suppliers', 'materials', 'components', 'packaging']),
    unchanged: COUNT_MAP(['suppliers', 'materials', 'components', 'packaging', 'boms']), bomVersionsCreated: { type: 'integer', minimum: 0 },
  }, ['created', 'updated', 'unchanged', 'bomVersionsCreated'])] },
  differences: { type: 'array', maxItems: 500, items: DIFFERENCE_ITEM },
  differencesTruncated: { type: 'boolean' }, differencesTotal: { type: 'integer', minimum: 0 },
  decisionsRequired: { type: 'array', maxItems: 100000, items: { type: 'string', maxLength: 128 } },
  packagingNeedingDecision: { type: 'array', maxItems: 100000, items: closed({ packagingId: { type: 'string', maxLength: 128 }, reasons: { type: 'array', maxItems: 1000, items: { type: 'string', maxLength: 256 } } }, ['packagingId', 'reasons']) },
  unusedDecisions: { type: 'array', maxItems: 100000, items: { type: 'string', maxLength: 128 } },
  reassessment: closed({ packagingAffected: { type: 'integer', minimum: 0 }, reassessmentRequired: { type: 'integer', minimum: 0 }, decisionsMissing: { type: 'integer', minimum: 0 } }, ['packagingAffected', 'reassessmentRequired', 'decisionsMissing']),
  warnings: { type: 'array', maxItems: 100, items: closed({ code: { type: 'string', maxLength: 64 }, column: { type: 'string', maxLength: 64 }, rows: { type: 'integer', minimum: 0 }, message: { type: 'string', maxLength: 1000 } }, ['code', 'column', 'rows', 'message']) },
}, ['counts', 'differences', 'differencesTruncated', 'differencesTotal', 'decisionsRequired', 'packagingNeedingDecision', 'unusedDecisions', 'reassessment', 'warnings']);

export const RUN_ITEM_SCHEMA = closed({
  id: UUID,
  kind: { type: 'string', pattern: KIND_PATTERN },
  mode: { type: 'string', enum: [...IMPORT_MODES] },
  status: { type: 'string', enum: STATUSES },
  createdAt: { type: 'string', format: 'date-time' },
  rowCounts: closed({ checked: { type: 'integer', minimum: 0 }, accepted: { type: 'integer', minimum: 0 }, rejected: { type: 'integer', minimum: 0 } }, ['checked', 'accepted', 'rejected']),
  errorsTotal: { type: 'integer', minimum: 0 },
  errorsTruncated: { type: 'boolean' },
  errors: { type: 'array', items: ERROR_ITEM_SCHEMA, maxItems: IMPORT_LIMITS.maxReportedErrors },
  replayed: { type: 'boolean' },
  preview: { anyOf: [{ type: 'null' }, PREVIEW_SCHEMA] },
}, ['id', 'kind', 'mode', 'status', 'createdAt', 'rowCounts', 'errorsTotal', 'errorsTruncated', 'errors', 'replayed', 'preview']);

// What the list carries: the run without the rows it refused and without the preview.
const { errors: _errors, preview: _preview, ...SUMMARY_PROPERTIES } = RUN_ITEM_SCHEMA.properties;
export const RUN_SUMMARY_SCHEMA = closed(SUMMARY_PROPERTIES, RUN_ITEM_SCHEMA.required.filter((name) => name !== 'errors' && name !== 'preview'));

// One run read by its id: the refused rows come a page at a time.
export const RUN_DETAIL_SCHEMA = closed(
  { ...RUN_ITEM_SCHEMA.properties, errorsOffset: { type: 'integer', minimum: 0 }, errorsLimit: { type: 'integer', minimum: 1, maximum: IMPORT_LIMITS.maxReportedErrors } },
  [...RUN_ITEM_SCHEMA.required, 'errorsOffset', 'errorsLimit'],
);
const DETAIL_QUERY = closed({
  errorsOffset: { type: 'integer', minimum: 0, description: 'The first refused row to return (default 0).' },
  errorsLimit: { type: 'integer', minimum: 1, maximum: IMPORT_LIMITS.maxReportedErrors, description: 'How many refused rows to return (default 100).' },
}, []);

const COLUMN_ITEM_SCHEMA = closed({
  name: { type: 'string', maxLength: 128 }, type: { type: 'string', maxLength: 32 }, required: { type: 'boolean' },
  values: { type: 'array', items: { type: 'string', maxLength: 128 } },
}, ['name', 'required']);

export const KIND_ITEM_SCHEMA = closed({
  kind: { type: 'string', pattern: KIND_PATTERN }, title: { type: 'string', maxLength: 300 }, permission: { type: 'string', maxLength: 64 },
  contentType: { type: 'string', enum: ['text/csv', 'application/json'] }, maxBytes: { type: 'integer', minimum: 1 }, maxRows: { type: 'integer', minimum: 1 },
  contentTypes: { type: 'array', minItems: 1, items: { type: 'string', enum: ['text/csv', 'application/json'] } },
  columns: { type: 'array', items: COLUMN_ITEM_SCHEMA },
}, ['kind', 'title', 'permission', 'contentType', 'maxBytes', 'maxRows', 'contentTypes', 'columns']);

const FILE_ITEM_SCHEMA = closed({
  file: { type: 'string', enum: MASTER_DATA_FILE_KINDS }, columns: { type: 'array', items: closed({ name: { type: 'string', maxLength: 64 }, required: { type: 'boolean' } }, ['name', 'required']) },
}, ['file', 'columns']);

// What can be exported: the files the import reads back (family `exchange`) and the reports of 1.4.0 (family `report`: the catalogue with its
// bills of materials, the results, the gaps, the missing evidence and the registers), in CSV or JSON, whole or paged, and for a supplier the part it owns.
const EXPORT_KIND_PATTERN = '^(register:)?[a-z][a-z0-9-]{1,62}$';
const EXPORT_KIND_SCHEMA = closed({
  kind: { type: 'string', pattern: EXPORT_KIND_PATTERN }, title: { type: 'string', maxLength: 300 },
  family: { type: 'string', enum: ['exchange', 'report'] },
  contentType: { type: 'string', enum: ['text/csv', 'application/json'] },
  formats: { type: 'array', minItems: 1, items: { type: 'string', enum: ['csv', 'json'] } },
  scopedToSupplier: { type: 'boolean' },
  columns: { type: 'array', items: { type: 'string', maxLength: 128 } },
}, ['kind', 'title', 'family', 'contentType', 'formats', 'scopedToSupplier', 'columns']);
const EXPORT_QUERY = closed({
  format: { type: 'string', enum: ['csv', 'json'], description: 'csv (default) or json; a file the import reads back is csv only.' },
  limit: { type: 'integer', minimum: 1, maximum: 50000 }, offset: { type: 'integer', minimum: 0 },
  supplierId: { type: 'string', minLength: 1, maxLength: 128, description: 'Narrows a report to one supplier (staff); a supplier reads its own whatever it sends.' },
}, []);

const IMPORT_QUERY = closed({ kind: { type: 'string', pattern: KIND_PATTERN }, mode: { type: 'string', enum: [...IMPORT_MODES] } }, ['kind', 'mode']);
const LIST_QUERY = {
  type: 'object',
  properties: { ...PAGE_QUERY_SCHEMA.properties, kind: { type: 'string', pattern: KIND_PATTERN }, status: { type: 'string', enum: STATUSES } },
  additionalProperties: false,
};

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'post', path: '/v2/imports', summary: 'Validate or apply one file of any kind: one transaction, every bad row named; master-data JSON may carry catalogueCsv with decisions', permission: 'packaging:write', limitClass: 'import', bodyLimit: IMPORT_BODY_LIMIT,
    requestContentTypes: ['text/csv', 'application/json'],
    requestHeaders: [
      { name: 'idempotency-key', description: 'Sending the same key and the same file again returns the first run instead of making a second.', required: false },
      { name: 'accept-language', description: 'The language of the row messages: en, pl or de.', required: false },
    ],
    request: { query: IMPORT_QUERY },
    response: { status: 200, schema: RUN_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 409, 413, 415, 422, 429],
  },
  {
    method: 'get', path: '/v2/imports', summary: 'List the import runs of the tenant, newest first, as summaries (counts and status); the refused rows and the preview are read from the run itself', permission: 'read', limitClass: 'read',
    request: { query: LIST_QUERY },
    response: { status: 200, schema: pageSchema(RUN_SUMMARY_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/imports/kinds', summary: 'List the kinds of file the import takes, with columns, media type and limits', permission: 'read', limitClass: 'read',
    response: { status: 200, schema: closed({ items: { type: 'array', items: KIND_ITEM_SCHEMA } }, ['items']) },
    errors: [401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/imports/kinds/:kind/template', summary: 'Download the empty file of one kind (the header of a CSV kind, the skeleton of the document)', permission: 'read', limitClass: 'read',
    request: { params: KIND_PARAMS },
    response: { status: 200, contentType: 'application/octet-stream' },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/imports/kinds/master-data/files', summary: 'List the entity files of the master data import (suppliers, materials, components, packaging, bom-lines) with their columns and limits', permission: 'packaging:write', limitClass: 'read',
    response: { status: 200, schema: closed({ limits: closed({ maxRows: { type: 'integer', minimum: 1 }, maxBytes: { type: 'integer', minimum: 1 }, maxReportedErrors: { type: 'integer', minimum: 1 } }, ['maxRows', 'maxBytes', 'maxReportedErrors']), items: { type: 'array', items: FILE_ITEM_SCHEMA } }, ['limits', 'items']) },
    errors: [401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/imports/kinds/master-data/files/:file/template', summary: 'Download the empty CSV file of one entity of the master data import (the header row)', permission: 'packaging:write', limitClass: 'read',
    request: { params: closed({ file: { type: 'string', enum: MASTER_DATA_FILE_KINDS } }, ['file']) },
    response: { status: 200, contentType: 'text/csv' },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/imports/:id', summary: 'Read one import run with the rows it refused (a page at a time) and its preview', permission: 'read', limitClass: 'read',
    request: { params: ID_PARAMS, query: DETAIL_QUERY },
    response: { status: 200, schema: RUN_DETAIL_SCHEMA },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/exports', summary: 'List what can be exported: the files the import takes back and the reports, with formats and whether a supplier may read them', permission: 'read', alternativePermissions: ['read-own'], limitClass: 'read',
    response: { status: 200, schema: closed({ items: { type: 'array', items: EXPORT_KIND_SCHEMA } }, ['items']) },
    errors: [401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/exports/:kind', summary: 'Export one kind: a file the import takes back unchanged, or a report in csv or json; a supplier reads the reports scoped to it', permission: 'read', alternativePermissions: ['read-own'], limitClass: 'bulkExport',
    request: { params: closed({ kind: { type: 'string', pattern: EXPORT_KIND_PATTERN } }, ['kind']), query: EXPORT_QUERY },
    response: { status: 200, contentType: 'application/octet-stream' },
    errors: [400, 401, 403, 404, 413, 429],
  },
]);

const refuse = (code, message, status) => Object.assign(new Error(message), { code, status });
const notFound = () => refuse('RESOURCE_NOT_FOUND', 'Resource not found.', 404);

// A media type with a charset other than UTF-8 is refused: the file is read as UTF-8 and nothing else.
function mediaTypeOk(request, wanted) {
  if (!request.is(wanted)) return false;
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/iu.exec(request.get('content-type') ?? '')?.[1];
  return charset === undefined || /^utf-?8$/iu.test(charset);
}

export function registerImportsV2Routes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, isAllowed } = deps;
  // The supplier role has no business here; it is answered as if the route did not exist.
  const staff = (request) => { if (request.identity?.role === 'supplier_user') throw notFound(); };
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    staff(request);
    requirePermission(request.identity, permission);
    await handler(request, response);
  });
  const localise = (request, run) => {
    const locale = requestLocale(request.get('accept-language'));
    const text = (item) => (item.code === 'FIELD_REMOVED' ? item.message : masterDataMessage(locale, item.code, errorMessage(locale, item.code, item.message)));
    return { ...run, errors: (run.errors ?? []).map((item) => ({ ...item, message: String(text(item) ?? item.message).slice(0, 500) })) };
  };
  const locatedRun = (request, run) => localise(request, run);

  app.post('/v2/imports', rateLimit('import'), express.raw({ type: ['text/csv', 'application/json'], limit: IMPORT_BODY_LIMIT }), guarded('packaging:write', async (request, response) => {
    const entry = importKind(request.query.kind);
    if (entry === null) throw refuse('IMPORT_KIND_UNKNOWN', 'This kind of file is not imported.', 422);
    const sent = entry.contentTypes.find((type) => mediaTypeOk(request, type));
    if (sent === undefined) throw refuse('IMPORT_CONTENT_TYPE_INVALID', `This kind takes ${entry.contentTypes.join(' or ')} in UTF-8.`, 415);
    const result = await runImport(pool, request.identity, {
      kind: entry.kind, mode: request.query.mode, body: request.body, contentType: sent, idempotencyKey: request.get('idempotency-key') ?? null,
      authorise: (permission) => requirePermission(request.identity, permission),
    });
    response.set('Cache-Control', 'no-store');
    if (request.query.mode === 'apply' && result.run.status === 'rejected') {
      response.set('Location', `/v2/imports/${result.run.id}`);
      // A file refused only for fields version 2 removed is answered with the code that says so, naming the first field.
      const removed = result.run.errors.length > 0 && result.run.errors.every((item) => item.code === 'FIELD_REMOVED');
      if (removed) throw refuse('FIELD_REMOVED', `Field "${result.run.errors[0].column}" no longer exists in version 2.`, 422);
      throw refuse('IMPORT_REJECTED', 'The import was rejected as a whole.', 422);
    }
    response.status(200).json({ ...locatedRun(request, result.run), replayed: result.replayed });
  }));

  app.get('/v2/imports', rateLimit('read'), guarded('read', async (request, response) => {
    const page = await listRuns(pool, request.identity, readRunPage(request.query));
    response.set('Cache-Control', 'no-store').json({ ...page, items: page.items });
  }));

  app.get('/v2/imports/kinds', rateLimit('read'), guarded('read', async (request, response) => {
    response.set('Cache-Control', 'no-store').json({ items: IMPORT_KINDS.map(describeImportKind) });
  }));

  app.get('/v2/imports/kinds/master-data/files', rateLimit('read'), guarded('packaging:write', async (request, response) => {
    response.set('Cache-Control', 'no-store').json({ limits: { ...BULK_LIMITS }, items: describeMasterDataFiles() });
  }));

  app.get('/v2/imports/kinds/master-data/files/:file/template', rateLimit('read'), guarded('packaging:write', async (request, response) => {
    const text = masterDataTemplate(String(request.params.file));
    if (text === null) throw notFound();
    response.set('Content-Type', 'text/csv; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="openppwr-template-master-data-${String(request.params.file)}.csv"`);
    response.set('Cache-Control', 'no-store');
    response.send(text);
  }));

  app.get('/v2/imports/kinds/:kind/template', rateLimit('read'), guarded('read', async (request, response) => {
    const entry = importKind(request.params.kind);
    if (entry === null) throw notFound();
    response.set('Content-Type', `${entry.contentType}; charset=utf-8`);
    response.set('Content-Disposition', `attachment; filename="openppwr-template-${entry.kind.replace(/[^A-Za-z0-9-]+/gu, '-')}.${entry.family === 'csv' ? 'csv' : 'json'}"`);
    response.set('Cache-Control', 'no-store');
    response.send(templateOf(entry));
  }));

  app.get('/v2/imports/:id', rateLimit('read'), guarded('read', async (request, response) => {
    const id = String(request.params.id);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) throw refuse('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    response.set('Cache-Control', 'no-store').json(locatedRun(request, await getRun(pool, request.identity, id.toLowerCase(), readErrorPage(request.query))));
  }));

  // Exports are read by staff (`read`) and, for the reports scoped to a supplier, by a supplier (`read-own`), as /v1/bulk/exports was.
  app.get('/v2/exports', rateLimit('read'), asyncRoute(async (request, response) => {
    if (!(isAllowed(request.identity, 'read') || isAllowed(request.identity, 'read-own'))) requirePermission(request.identity, 'read');
    const staff = isAllowed(request.identity, 'read');
    const exchange = staff ? IMPORT_KINDS.map((entry) => ({
      kind: entry.kind, title: entry.title, family: 'exchange', contentType: entry.contentType, formats: [entry.family === 'document' ? 'json' : 'csv'], scopedToSupplier: false, columns: [],
    })) : [];
    const reports = Object.entries(EXPORT_RESOURCES).filter(([, resource]) => staff || resource.scoped).map(([key, resource]) => ({
      kind: key, title: key.replace(/-/gu, ' '), family: 'report', contentType: 'text/csv', formats: ['csv', 'json'], scopedToSupplier: resource.scoped, columns: resource.columns.map((item) => item.key),
    }));
    response.set('Cache-Control', 'no-store').json({ items: [...exchange, ...reports] });
  }));

  app.get('/v2/exports/:kind', rateLimit('bulkExport'), asyncRoute(async (request, response) => {
    if (!(isAllowed(request.identity, 'read') || isAllowed(request.identity, 'read-own'))) requirePermission(request.identity, 'read');
    const staff = isAllowed(request.identity, 'read');
    const kind = String(request.params.kind);
    const query = readExportQuery(request.query);
    const entry = importKind(kind);
    if (entry !== null) {
      if (!staff) throw notFound();
      if (entry.family === 'document') {
        if (request.query.format !== undefined && request.query.format !== 'json') throw refuse('BULK_FORMAT_INVALID', 'This kind is exported as json.', 400);
        const { document, filename } = await exportMasterData(pool, request.identity, {});
        response.set('Content-Type', 'application/json; charset=utf-8');
        response.set('Content-Disposition', `attachment; filename="${filename}"`);
        response.set('Cache-Control', 'no-store');
        response.send(`${JSON.stringify(document, null, 2)}\n`);
        return;
      }
      if (!EXCHANGE_CSV_KINDS.includes(entry.kind)) throw notFound();
      if (request.query.format !== undefined && request.query.format !== 'csv') throw refuse('BULK_FORMAT_INVALID', 'A file the import reads back is csv.', 400);
    }
    const resource = entry === null ? exportResource(kind) : null;
    if (entry === null && resource === null) throw notFound();
    if (!staff && resource !== null) {
      // A report not scoped to a supplier needs `read`, and a supplier may name only itself.
      if (!resource.scoped) requirePermission(request.identity, 'read');
      if (query.supplierId !== null && query.supplierId !== request.identity.supplierId) throw notFound();
    }
    response.set('Cache-Control', 'no-store');
    let aborted = false;
    response.once('close', () => { aborted = true; });
    const write = (text) => {
      if (aborted) throw new Error('client closed the connection');
      return response.write(text) ? Promise.resolve() : new Promise((resolve) => { response.once('drain', resolve); response.once('close', resolve); });
    };
    const begin = ({ contentType, filename }) => {
      response.set('Content-Type', contentType);
      response.set('Content-Disposition', `attachment; filename="${filename}"`);
      response.status(200);
    };
    try {
      if (entry !== null) await streamExchangeExport(pool, request.identity, `exchange-${entry.kind}`, exchangeResource(entry), { limit: query.limit, offset: query.offset, begin, write });
      else await streamBulkExport(pool, request.identity, kind, { format: query.format, limit: query.limit, offset: query.offset, supplierId: staff ? query.supplierId : null, begin, write });
      response.end();
    } catch (error) {
      // Once the first byte is out the status is spent: the only honest signal left is to cut the connection.
      if (response.headersSent) { response.destroy(); return; }
      throw error;
    }
  }));
}
