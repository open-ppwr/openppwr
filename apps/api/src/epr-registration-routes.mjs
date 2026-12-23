// HTTP routes of the registration records of Article 44 and Annex IX.
//
//   registerEprRegistrationRoutes(app, deps)   - the route module form of `createApp({ routeModules: [registerEprRegistrationRoutes] })`.
//
//   /v1/national-producer-registers          tenant-wide facts: does the register of a Member State work, and from which day (44(1))
//   /v1/epr-simplified-thresholds            lower thresholds a Member State set for a calendar year (44(8))
//   /v1/economic-operators/:id/epr-report-submissions   was the annual report of a year submitted (44(7), (8))
//   /v1/packaging/:id/epr-registration-inputs           the inputs of the registration rules for one packaging
//   /v1/epr/report-variant                              which report applies to a year and Member State (44(8)); information only
//
// `deps` is the frozen object `createApp` hands to every module; a module builds no pool, limiter or authentication of its own.
// Reads need `read`; writes of the tenant-wide facts and of the operator's report statements need `gap:manage` (as the other
// operator-level EPR registers); `deps.eprPermissions` may override them. PUT and DELETE answer 405: a correction is a new row.
//
// Working format. The implementing act of Article 44(14) is not adopted; nothing here is a national register format, and a recorded
// submission is not an acceptance by a register.

import { fail } from './append-only-register.mjs';
import { DEFAULT_EPR_PERMISSIONS, readStatementQuery } from './epr-routes.mjs';
import { EPR_REGISTRATION_OPERATOR_REGISTERS, EPR_REGISTRATION_TENANT_REGISTERS } from './epr-registration-registers.mjs';
import { loadEprRegistrationInputs, loadReportVariants } from './epr-registration-service.mjs';
import { REGISTRATION_NOTICE } from '../../../packages/packaging-master/src/epr-registration.mjs';
import { readAssessmentDate } from './reuse-route-kit.mjs';

export function registerEprRegistrationRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requirePkgId, requireUuid, parsePagination } = deps;
  const permissions = { ...DEFAULT_EPR_PERMISSIONS, ...(deps.eprPermissions ?? {}) };
  const json = express.json({ limit: '16kb' });
  const listOptions = (request) => ({ ...parsePagination(request.query), current: request.query?.current === 'true', query: request.query });

  const mount = (route, register, scopeOf) => {
    app.get(route, rateLimit('read'), asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.read);
      response.json(await register.list(pool, request.identity, scopeOf(request), listOptions(request)));
    }));
    app.post(route, rateLimit('gapWrite'), json, asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.operatorWrite);
      response.status(201).json(await register.record(pool, request.identity, scopeOf(request), request.body));
    }));
    for (const method of ['put', 'delete']) {
      app[method](route, rateLimit('gapWrite'), asyncRoute(async (request) => {
        requirePermission(request.identity, permissions.operatorWrite);
        scopeOf(request);
        throw register.rejectRewrite();
      }));
    }
  };

  for (const { path, register } of EPR_REGISTRATION_TENANT_REGISTERS) mount(`/v1/${path}`, register, () => null);
  for (const { path, register } of EPR_REGISTRATION_OPERATOR_REGISTERS) mount(`/v1/economic-operators/:id/${path}`, register, (request) => requireUuid(request.params.id));

  app.get('/v1/packaging/:id/epr-registration-inputs', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.read);
    const at = readAssessmentDate(request.query);
    response.json({ ...(await loadEprRegistrationInputs(pool, request.identity, requirePkgId(request.params.id), { at })), notice: REGISTRATION_NOTICE });
  }));

  app.get('/v1/epr/report-variant', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, permissions.read);
    const { format, ...selection } = readStatementQuery({ ...request.query, format: 'json' });
    if (format !== 'json') throw fail('EPR_FORMAT_INVALID', 'Field "format" must be json.', 400);
    response.json(await loadReportVariants(pool, request.identity, selection));
  }));
}
