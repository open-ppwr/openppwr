// HTTP routes of the bulk import and export.
//
//   registerBulkRoutes(app, deps)   a route module: `createApp({ routeModules: [registerBulkRoutes] })`.
//
// `deps` is the frozen object `createApp` hands to every module; a module builds no pool, limiter or authentication of its
// own. Supplier access has its own module (`supplier-access-service.mjs`) because it needs the credential pool.
//
//   GET  /v1/bulk/registers                         the registers that can be imported, with their columns
//   GET  /v1/bulk/registers/:key/template.csv       the empty CSV file of one register (the header row)
//   POST /v1/bulk/registers/:key/import             text/csv body; `?dryRun=true` checks and writes nothing;
//                                                   header `Idempotency-Key` required for a real import
//   GET  /v1/bulk/exports                           the resources that can be exported
//   GET  /v1/bulk/exports/:resource                 `?format=csv|json`, optional `limit`, `offset`, `supplierId`
//
// Permissions. An import needs the permission of the single-row route of the register (`packaging:write` or `gap:manage`),
// so a role that may not record one row may not import a file of them. An export of the catalogue and of a register needs
// `read`; the assessments, the gaps and the missing evidence also accept `read-own`, and then only the caller's own
// supplier is exported.

import { errorMessage, requestLocale } from './error-messages.mjs';
import { BULK_LIMITS, bulkError, templateCsv } from './bulk-csv.mjs';
import { bulkMessageTemplate } from './bulk-messages.mjs';
import { BULK_REGISTERS, bulkRegister, describeBulkRegister } from './bulk-registers.mjs';
import { importBulkCsv } from './bulk-import-service.mjs';
import { EXPORT_MAX_ROWS, EXPORT_PAGE_MAX, EXPORT_RESOURCES, exportResource, streamBulkExport } from './bulk-export-service.mjs';

export const DEFAULT_BULK_PERMISSIONS = Object.freeze({ read: 'read', readOwn: 'read-own' });

const localize = (locale, code, fallback) => {
  if (locale === 'en') return bulkMessageTemplate('en', code) !== undefined && code.startsWith('BULK_') ? bulkMessageTemplate('en', code) : fallback;
  return bulkMessageTemplate(locale, code) ?? errorMessage(locale, code, fallback);
};

// One query value, strictly: an array or an object (`limit[]=1`) is refused rather than read as absent.
function queryValue(query, name) {
  const raw = query?.[name];
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw bulkError('BULK_FORMAT_INVALID', `Field "${name}" must be a single value.`);
  return raw;
}

function wholeNumber(query, name, { min, max }) {
  const raw = queryValue(query, name);
  if (raw === null) return null;
  const value = /^[0-9]{1,9}$/u.test(raw) ? Number(raw) : NaN;
  if (!(value >= min && value <= max)) throw bulkError('BULK_FORMAT_INVALID', `Field "${name}" must be a whole number between ${min} and ${max}.`);
  return value;
}

export function readExportQuery(query) {
  const format = queryValue(query, 'format') ?? 'csv';
  if (!['csv', 'json'].includes(format)) throw bulkError('BULK_FORMAT_INVALID', 'Field "format" must be csv or json.');
  const limit = wholeNumber(query, 'limit', { min: 1, max: EXPORT_PAGE_MAX });
  const offset = wholeNumber(query, 'offset', { min: 0, max: 100_000_000 }) ?? 0;
  const supplierId = queryValue(query, 'supplierId');
  if (supplierId !== null && (supplierId.length > 128 || /\p{Cc}/u.test(supplierId))) throw bulkError('BULK_FORMAT_INVALID', 'Field "supplierId" is not valid.');
  return { format, limit, offset, supplierId };
}

export function registerBulkRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, isAllowed } = deps;
  const permissions = { ...DEFAULT_BULK_PERMISSIONS, ...(deps.bulkPermissions ?? {}) };

  const registerOr404 = (key) => {
    const spec = bulkRegister(key);
    if (spec === null) throw bulkError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    return spec;
  };

  app.get('/v1/bulk/registers', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.read);
    response.json({ limits: BULK_LIMITS, items: BULK_REGISTERS.map(describeBulkRegister) });
  }));

  app.get('/v1/bulk/registers/:key/template.csv', rateLimit('read'), asyncRoute(async (request, response) => {
    const spec = registerOr404(request.params.key);
    requirePermission(request.identity, spec.permission);
    response.set('Content-Type', 'text/csv; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="openppwr-${spec.key}-template.csv"`);
    response.set('Cache-Control', 'no-store');
    response.send(templateCsv({ columns: spec.columns.map((item) => ({ name: item.name })) }));
  }));

  // ---- import: all or nothing -------------------------------------------------------------------------
  app.post('/v1/bulk/registers/:key/import', rateLimit('import'), express.raw({ type: ['text/csv'], limit: BULK_LIMITS.maxBytes }), asyncRoute(async (request, response) => {
    const spec = registerOr404(request.params.key);
    requirePermission(request.identity, spec.permission);
    const locale = requestLocale(request.get('accept-language'));
    const dry = queryValue(request.query, 'dryRun');
    if (dry !== null && !['true', 'false'].includes(dry)) throw bulkError('BULK_FORMAT_INVALID', 'Field "dryRun" must be true or false.');
    const dryRun = dry === 'true';
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) throw bulkError('BULK_IMPORT_INVALID', 'The body must be a non-empty text/csv document.');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(request.body);
    } catch {
      throw bulkError('BULK_IMPORT_INVALID', 'The body is not valid UTF-8.');
    }
    const withMessages = (rowErrors) => rowErrors.map((item) => ({ ...item, message: localize(locale, item.code, item.message) }));
    try {
      const result = await importBulkCsv(pool, request.identity, spec.key, text, { dryRun, idempotencyKey: request.get('idempotency-key') });
      response.set('Cache-Control', 'no-store');
      if (result.rowErrors) result.rowErrors = withMessages(result.rowErrors);
      response.status(result.dryRun || result.replayed ? 200 : 201).json(result);
    } catch (error) {
      if (!Array.isArray(error?.rowErrors)) throw error;
      // The shared error responder carries a code and a message only; the per-row report is the point of this answer.
      response.status(Number(error.status) || 422).json({
        error: {
          code: error.code,
          message: localize(locale, error.code, error.message),
          rowsChecked: error.rowsChecked ?? null,
          rowErrorsTotal: error.rowErrorsTotal ?? error.rowErrors.length,
          rowErrors: withMessages(error.rowErrors),
        },
      });
    }
  }));

  // ---- export: streamed, with the spreadsheet-formula guard -------------------------------------------
  app.get('/v1/bulk/exports', rateLimit('read'), asyncRoute(async (request, response) => {
    const staff = isAllowed(request.identity, permissions.read);
    if (!staff) requirePermission(request.identity, permissions.readOwn);
    response.json({
      maxRowsWithoutPaging: EXPORT_MAX_ROWS, maxPageSize: EXPORT_PAGE_MAX,
      items: Object.entries(EXPORT_RESOURCES)
        .filter(([, resource]) => staff || resource.scoped)
        .map(([key, resource]) => ({ resource: key, scopedToSupplier: resource.scoped, columns: resource.columns.map((item) => item.key) })),
    });
  }));

  app.get('/v1/bulk/exports/:resource', rateLimit('bulkExport'), asyncRoute(async (request, response) => {
    const resource = exportResource(request.params.resource);
    if (resource === null) throw bulkError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    const staff = isAllowed(request.identity, permissions.read);
    // A resource not scoped to a supplier needs `read`; a scoped one accepts `read-own` as well, and the service then
    // narrows it to the caller's supplier.
    if (!staff) {
      if (!resource.scoped) requirePermission(request.identity, permissions.read);
      requirePermission(request.identity, permissions.readOwn);
    }
    const { format, limit, offset, supplierId } = readExportQuery(request.query);
    if (!staff && supplierId !== null && supplierId !== request.identity.supplierId) throw bulkError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);

    let aborted = false;
    response.once('close', () => { aborted = true; });
    const write = (text) => {
      if (aborted) throw new Error('client closed the connection');
      return response.write(text) ? Promise.resolve() : new Promise((resolve) => { response.once('drain', resolve); response.once('close', resolve); });
    };
    try {
      await streamBulkExport(pool, request.identity, request.params.resource, {
        format, limit, offset, supplierId: staff ? supplierId : null, write,
        begin: ({ contentType, filename }) => {
          response.set('Content-Type', contentType);
          response.set('Content-Disposition', `attachment; filename="${filename}"`);
          response.set('Cache-Control', 'no-store');
          response.status(200);
        },
      });
      response.end();
    } catch (error) {
      // Once the first byte is out the status is spent: the only honest signal left is to cut the connection.
      if (response.headersSent) { response.destroy(); return; }
      throw error;
    }
  }));
}
