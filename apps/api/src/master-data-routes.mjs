// HTTP routes of the master data update.
//
//   registerMasterDataRoutes(app, deps)   a route module (see `route-modules.mjs`); `deps` is the frozen object `createApp` hands
//                                         to every module, a module builds no pool, limiter or authentication of its own.
//
//   GET  /v1/master-data/files                       the file kinds and their columns
//   GET  /v1/master-data/files/:kind/template.csv    the empty CSV file of one kind (the header row)
//   POST /v1/master-data/imports                     application/json; header `Idempotency-Key` required unless `dryRun`
//
// The body of the import:
//
//   {
//     "dryRun": true,                         optional; report every difference field by field and write nothing
//     "payload": { ...import contract... },   the JSON form, as for POST /v1/imports (`schemaVersion` 1.0 to 1.2)
//     "files": { "packaging": "<csv>", ... }, the CSV form: any of suppliers, materials, components, packaging, bom-lines
//     "decisions": { "PKG-1": { "conformityMayBeAffected": false, "reassessmentRequired": false }, "*": { ... } }
//   }
//
// Exactly one of `payload` and `files`. The mode is always the update mode (create what is missing, change what differs, give a
// changed bill of materials a new version, skip what is identical); a file that must only create keeps using POST /v1/imports.
//
// Permission: `packaging:write`, the permission of recording a packaging by hand. Row-level security scopes every statement to
// the caller's tenant.

import { createHash } from 'node:crypto';
import { errorMessage, requestLocale } from './error-messages.mjs';
import { BULK_LIMITS } from './bulk-csv.mjs';
import { describeMasterDataFiles, masterDataTemplate, MASTER_DATA_FILE_KINDS, readMasterDataCsv } from './master-data-csv.mjs';
import { masterDataMessage } from './master-data-messages.mjs';
import { executeMasterDataImport } from './master-data-service.mjs';

// `decide`: the Article 15(4) decision (may conformity be affected, is a new assessment required) is the permission of the change
// log form (`gap:manage`), not of editing master data. A request that carries decisions needs both.
export const DEFAULT_MASTER_DATA_PERMISSIONS = Object.freeze({ write: 'packaging:write', decide: 'gap:manage' });
export const MASTER_DATA_BODY_LIMIT = '12mb';

const refuse = (code, message, status = 400, extra = {}) => Object.assign(new Error(message), { code, status, ...extra });

export function readMasterDataRequest(raw) {
  if (!Buffer.isBuffer(raw) || raw.length === 0) throw refuse('MASTER_DATA_REQUEST_INVALID', 'The body must be a non-empty JSON document.');
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { throw refuse('MASTER_DATA_REQUEST_INVALID', 'The body is not valid JSON.'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw refuse('MASTER_DATA_REQUEST_INVALID', 'The body must be a JSON object.');
  const allowed = ['dryRun', 'payload', 'files', 'decisions', 'mode'];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) throw refuse('MASTER_DATA_REQUEST_INVALID', `Field "${unknown[0].slice(0, 40).replace(/[^\x20-\x7e]/gu, '?')}" is not accepted by this endpoint.`);
  if (body.mode !== undefined && body.mode !== 'update') throw refuse('IMPORT_MODE_INVALID', 'Field "mode" must be update.');
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') throw refuse('MASTER_DATA_REQUEST_INVALID', 'Field "dryRun" must be true or false.');
  if ((body.payload === undefined) === (body.files === undefined)) throw refuse('MASTER_DATA_REQUEST_INVALID', 'Send exactly one of "payload" and "files".');
  return body;
}

export function registerMasterDataRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission } = deps;
  const permissions = { ...DEFAULT_MASTER_DATA_PERMISSIONS, ...(deps.masterDataPermissions ?? {}) };

  app.get('/v1/master-data/files', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.write);
    response.json({ limits: BULK_LIMITS, items: describeMasterDataFiles() });
  }));

  app.get('/v1/master-data/files/:kind/template.csv', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.write);
    if (!MASTER_DATA_FILE_KINDS.includes(request.params.kind)) throw refuse('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    response.set('Content-Type', 'text/csv; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="openppwr-master-data-${request.params.kind}-template.csv"`);
    response.set('Cache-Control', 'no-store');
    response.send(masterDataTemplate(request.params.kind));
  }));

  app.post('/v1/master-data/imports', rateLimit('import'), express.raw({ type: ['application/json'], limit: MASTER_DATA_BODY_LIMIT }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.write);
    const locale = requestLocale(request.get('accept-language'));
    const text = (error) => masterDataMessage(locale, error.code, errorMessage(locale, error.code, error.message));
    const localise = (items) => items.map((item) => ({ ...item, message: masterDataMessage(locale, item.code, errorMessage(locale, item.code, item.message ?? item.code)) }));
    try {
      const body = readMasterDataRequest(request.body);
      if (body.decisions !== undefined && body.decisions !== null && !(typeof body.decisions === 'object' && !Array.isArray(body.decisions) && Object.keys(body.decisions).length === 0)) requirePermission(request.identity, permissions.decide);
      let payload = body.payload;
      let sources = null;
      let csvErrors = [];
      if (body.files !== undefined) {
        const read = readMasterDataCsv(body.files);
        payload = read.payload;
        sources = read.sources;
        csvErrors = read.errors;
        if (csvErrors.length) throw refuse('MASTER_DATA_VALIDATION_FAILED', 'The files are not valid.', 422, { rowErrors: csvErrors, rowErrorsTotal: csvErrors.length, rowsChecked: read.rowsChecked });
      }
      const checksum = createHash('sha256').update('update\n').update(request.body).digest('hex');
      const result = await executeMasterDataImport(pool, request.identity, {
        payload, sources, checksum, idempotencyKey: request.get('idempotency-key'), decisions: body.decisions, dryRun: body.dryRun === true,
      });
      response.set('Cache-Control', 'no-store');
      response.status(result.dryRun || result.replayed ? 200 : 201).json(result);
    } catch (error) {
      if (!Array.isArray(error?.rowErrors) && !Array.isArray(error?.missingDecisions)) throw error;
      // The shared error responder carries a code and a message only; the per-row report and the list of missing decisions are
      // the point of these answers.
      response.status(Number(error.status) || 422).json({
        error: {
          code: error.code, message: text(error),
          ...(Array.isArray(error.rowErrors) ? { rowsChecked: error.rowsChecked ?? null, rowErrorsTotal: error.rowErrorsTotal ?? error.rowErrors.length, rowErrors: localise(error.rowErrors.slice(0, BULK_LIMITS.maxReportedErrors)) } : {}),
          ...(Array.isArray(error.missingDecisions) ? { missingDecisions: error.missingDecisions, packagingNeedingDecision: error.packagingNeedingDecision } : {}),
        },
      });
    }
  }));
}
