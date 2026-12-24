// HTTP routes of the EPR registers, the annual statement and the quantity import.
//
//   registerEprRoutes(app, deps)   - the route module form of `createApp({ routeModules: [registerEprRoutes] })`.
//
// `deps` is the frozen object `createApp` hands to every module ({ express, pool, rateLimit, asyncRoute,
// requirePermission, requirePkgId, requireUuid, isAllowed, withTenantTransaction, parsePagination, scopeToOwn }); a module
// builds no pool, limiter or authentication of its own. `deps.eprPermissions` may override the three permission names
// below, which is how a deployment moves the operator-level writes to a dedicated permission without editing this file.
//
// Working format. The implementing act of Article 44(14) (format of registration and reporting) is not adopted. The
// statement and its CSV are a working format of this product, not a national register format; national registers and their
// deadlines remain separate. The suspension of Article 45(3) for small Union producers is not published in the Official
// Journal and is not modelled.

import { EPR_NOTICE } from '../../../packages/packaging-master/src/epr.mjs';
import { fail } from './append-only-register.mjs';
import { eprMessageTemplate } from './epr-messages.mjs';
import { endUserInformation, eprCategories, eprMandates, eprTransfers, producerStatus, recordQuantity, eprQuantities } from './epr-registers.mjs';
import { eprRegistrationChangeNotifications } from './derogation-facts-service.mjs';
import { OBLIGATION_OPERATOR_REGISTERS } from './obligation-records-service.mjs';
import { describeRegisterPath, registerRouteDescriptor } from './v2-shapes.mjs';
import { annualStatement, importQuantities, isCountry, isUuid, loadRuleInputs, statementCsv, IMPORT_LIMITS } from './epr-service.mjs';

export const DEFAULT_EPR_PERMISSIONS = Object.freeze({ read: 'read', quantityWrite: 'packaging:write', operatorWrite: 'gap:manage' });

const OPERATOR_REGISTERS = Object.freeze([
  { path: 'epr-status', register: producerStatus },
  { path: 'epr-mandates', register: eprMandates },
  { path: 'epr-data-transfers', register: eprTransfers },
  { path: 'epr-end-user-information', register: endUserInformation },
  // Article 44(12): a producer's notification of a change in its registration data (migration 078), per operator and country.
  { path: 'registration-change-notifications', register: eprRegistrationChangeNotifications },
  // Article 47 (migration 084): the authorisation on fulfilment of EPR and the notification of its changes.
  ...OBLIGATION_OPERATOR_REGISTERS,
]);

const asciiOnly = (text) => String(text).normalize('NFKD').replace(/[^\x20-\x7e]/gu, '');
const localeOf = (request) => {
  const language = String(request.get('accept-language') ?? '').toLowerCase().split(',')[0].trim().split('-')[0];
  return ['pl', 'de'].includes(language) ? language : 'en';
};

// A single query value. An array (`year[]=1`) or an object is refused: the extended query parser yields them, and serving
// the request as if the parameter were absent would hide the mistake.
function queryValue(query, name) {
  const raw = query?.[name];
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw fail('EPR_FORMAT_INVALID', `Field "${name}" must be a single value.`, 400);
  return raw;
}

export function readStatementQuery(query) {
  const rawYear = queryValue(query, 'year');
  const year = rawYear !== null && /^[0-9]{4}$/u.test(rawYear) ? Number(rawYear) : NaN;
  if (!(year >= 2000 && year <= 2100)) throw fail('EPR_YEAR_INVALID', 'Field "year" is not a calendar year between 2000 and 2100.', 400);
  const countryCode = queryValue(query, 'countryCode');
  if (countryCode !== null && !isCountry(countryCode)) throw fail('EPR_FORMAT_INVALID', 'Field "countryCode" must be two capital letters (ISO 3166-1 alpha-2).', 400);
  const producerOperatorId = queryValue(query, 'producerOperatorId');
  if (producerOperatorId !== null && !isUuid(producerOperatorId)) throw fail('EPR_FORMAT_INVALID', 'Field "producerOperatorId" must be an identifier.', 400);
  const format = queryValue(query, 'format') ?? 'json';
  if (!['json', 'csv'].includes(format)) throw fail('EPR_FORMAT_INVALID', 'Field "format" must be csv or json.', 400);
  return { year, countryCode, producerOperatorId: producerOperatorId?.toLowerCase() ?? null, format };
}

export function registerEprRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requirePkgId, requireUuid, parsePagination } = deps;
  const permissions = { ...DEFAULT_EPR_PERMISSIONS, ...(deps.eprPermissions ?? {}) };
  const json = express.json({ limit: '16kb' });

  const listOptions = (request) => ({ ...parsePagination(request.query), current: request.query?.current === 'true', query: request.query });

  // ---- packaging-scoped registers ---------------------------------------------------------------------
  const packagingRegisters = [
    { path: 'epr-categories', register: eprCategories, record: (identity, id, body) => eprCategories.record(pool, identity, id, body) },
    { path: 'market-quantities', register: eprQuantities, record: (identity, id, body) => recordQuantity(pool, identity, id, body) },
  ];
  for (const { path, register, record } of packagingRegisters) {
    const route = `/v2/packaging/:id/${path}`;
    const list = asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.read);
      response.json(await register.list(pool, request.identity, requirePkgId(request.params.id), listOptions(request)));
    });
    list.mirror = registerRouteDescriptor(register, { kind: 'list', permission: permissions.read, ...describeRegisterPath(route) });
    app.get(route, rateLimit('read'), list);
    const create = asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.quantityWrite);
      response.status(201).json(await record(request.identity, requirePkgId(request.params.id), request.body));
    });
    create.mirror = registerRouteDescriptor(register, { kind: 'record', permission: permissions.quantityWrite, ...describeRegisterPath(route) });
    app.post(route, rateLimit('gapWrite'), json, create);
  }

  // ---- operator-scoped registers ----------------------------------------------------------------------
  for (const { path, register } of OPERATOR_REGISTERS) {
    const route = `/v2/economic-operators/:id/${path}`;
    const list = asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.read);
      response.json(await register.list(pool, request.identity, requireUuid(request.params.id), listOptions(request)));
    });
    list.mirror = registerRouteDescriptor(register, { kind: 'list', permission: permissions.read, ...describeRegisterPath(route) });
    app.get(route, rateLimit('read'), list);
    const create = asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.operatorWrite);
      response.status(201).json(await register.record(pool, request.identity, requireUuid(request.params.id), request.body));
    });
    create.mirror = registerRouteDescriptor(register, { kind: 'record', permission: permissions.operatorWrite, ...describeRegisterPath(route) });
    app.post(route, rateLimit('gapWrite'), json, create);
  }

  // ---- CSV import of quantities: all or nothing --------------------------------------------------------
  app.post('/v2/market-quantities/import', rateLimit('import'), express.raw({ type: ['text/csv'], limit: IMPORT_LIMITS.maxBytes }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.quantityWrite);
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      throw fail('EPR_IMPORT_INVALID', 'The body must be a non-empty text/csv document.', 400);
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(request.body);
    } catch {
      throw fail('EPR_IMPORT_INVALID', 'The body is not valid UTF-8.', 400);
    }
    try {
      response.status(201).json(await importQuantities(pool, request.identity, text));
    } catch (error) {
      if (!Array.isArray(error?.rowErrors)) throw error;
      // The shared error responder carries a code and a message only; the per-row report is the point of this answer.
      const locale = localeOf(request);
      response.status(Number(error.status) || 422).json({
        error: {
          code: error.code,
          message: locale === 'en' ? error.message : (eprMessageTemplate(locale, error.code) ?? error.message),
          rowsChecked: error.rowsChecked ?? null,
          rowErrorsTotal: error.rowErrorsTotal ?? error.rowErrors.length,
          rowErrors: error.rowErrors,
        },
      });
    }
  }));

  // ---- annual statement and the inputs of the draft rules ---------------------------------------------
  app.get('/v2/epr/annual-statement', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.read);
    const { format, ...selection } = readStatementQuery(request.query);
    const statement = await annualStatement(pool, request.identity, selection);
    if (format === 'json') {
      response.json(statement);
      return;
    }
    response.set('Content-Type', 'text/csv; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="epr-annual-statement-working-format-${statement.year}.csv"`);
    response.set('X-OpenPPWR-Notice', asciiOnly(EPR_NOTICE.en));
    response.set('Cache-Control', 'no-store');
    response.send(statementCsv(statement));
  }));

  app.get('/v2/packaging/:id/epr-rule-inputs', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.read);
    response.json(await loadRuleInputs(pool, request.identity, requirePkgId(request.params.id)));
  }));
}
