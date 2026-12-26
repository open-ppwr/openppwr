// The route modules mounted by the production server, in one list so that the server and the start-up test
// (`apps/api/test/route-modules-wiring.integration.test.mjs`) cannot disagree about what is mounted.
//
// Adding a module here is the whole wiring step: `createApp` calls each function after every built-in route and
// before the error responder, so authentication, rate limiting, security headers and error mapping apply to the
// module's routes exactly as they do to built-in ones.

import { registerDerogationFactsRoutes } from './derogation-facts-service.mjs';
import { registerDeclaredRecordRoutes } from './declared-records-service.mjs';
import { registerAwaitingActRecordRoutes } from './awaiting-act-records-service.mjs';
import { registerActIndependentRecordRoutes } from './act-independent-records-service.mjs';
import { registerObligationRecordsRoutes } from './obligation-records-service.mjs';
import { registerEprRoutes } from './epr-routes.mjs';
import { registerEprRegistrationRoutes } from './epr-registration-routes.mjs';
import { registerCompostabilityRoutes } from './compostability-service.mjs';
import { registerRecycledContentPlantsRoutes } from './recycled-content-plants-service.mjs';
import { registerReuseCountsRoutes } from './reuse-counts-service.mjs';
import { registerActCriteriaRoutes } from './act-criteria-service.mjs';
import { registerMinimisationRoutes } from './minimisation-service.mjs';
import { registerReuseSystemsRoutes } from './reuse-systems-service.mjs';
import { registerReuseTargetsRoutes } from './reuse-targets-service.mjs';
import { registerSiteDutiesRoutes } from './site-duties-service.mjs';
import { registerWorkingReportRoutes } from './working-report-service.mjs';
import { createSupplierAccessRoutes } from './supplier-access-service.mjs';
import { registerRecordedInfringementRoutes, ROUTE_CONTRACT as INFRINGEMENT_CONTRACT } from './recorded-infringements.mjs';
import { v2Module } from './api-version.mjs';
import { createStaffAccessRoutes, ROUTE_CONTRACT as STAFF_ACCESS_CONTRACT } from './staff-access-service.mjs';
import { registerAssessmentRunRoutes, ROUTE_CONTRACT as RUN_CONTRACT } from './assessment-run-service.mjs';
import { registerSurveyRoutes, ROUTE_CONTRACT as SURVEY_CONTRACT } from './survey-service.mjs';
import { registerImportsV2Routes, ROUTE_CONTRACT as IMPORTS_CONTRACT } from './imports-v2-routes.mjs';
import { registerCatalogV2Routes, ROUTE_CONTRACT as CATALOG_CONTRACT } from './catalog-v2-routes.mjs';
import { registerAssessmentsV2Routes, ROUTE_CONTRACT as ASSESSMENTS_CONTRACT } from './assessments-v2-routes.mjs';
import { registerJobsV2Routes, ROUTE_CONTRACT as JOBS_CONTRACT } from './jobs-v2-routes.mjs';
import { registerViewsV2Routes, ROUTE_CONTRACT as VIEWS_CONTRACT } from './views-v2-routes.mjs';

export const ROUTE_MODULES = Object.freeze([
  registerEprRoutes,
  registerReuseSystemsRoutes,
  registerMinimisationRoutes,
  registerSiteDutiesRoutes,
  registerReuseTargetsRoutes,
  registerDerogationFactsRoutes,
  registerDeclaredRecordRoutes,
  registerAwaitingActRecordRoutes,
  registerActIndependentRecordRoutes,
  registerObligationRecordsRoutes,
  registerWorkingReportRoutes,
  registerEprRegistrationRoutes,
  registerCompostabilityRoutes,
  registerRecycledContentPlantsRoutes,
  registerReuseCountsRoutes,
  registerActCriteriaRoutes,
]);

// The /v1 modules the server mounts, in the one place the server and the route inventory both read. Modules that need a
// database principal of their own take the pool here; null makes them answer 404 for what they cannot do.
export function buildV1Modules({ supplierAccessPool = null } = {}) {
  return Object.freeze([...ROUTE_MODULES, createSupplierAccessRoutes({ credentialPool: supplierAccessPool })]);
}

// The /v2 modules. Each entry pairs a registration function with its ROUTE_CONTRACT (api-version.mjs); createApp
// mounts them through registerV2Modules, which refuses a module that registers a route its contract does not list and one
// that leaves a listed route unregistered. Modules that need a database principal of their own are built here from the
// pools the server passes in; a missing pool is passed as null and the module answers 404 for what it cannot do, so the
// inventory (scripts/validation/api-inventory.mjs) sees the same routes as a running server.
//
// Adding a /v2 module is the whole wiring step: export registerXxxRoutes and ROUTE_CONTRACT, add one v2Module(...) line
// below, then regenerate docs/api/openapi-v2.json (npm run contract:generate).
export function buildV2Modules({ staffAccessPool = null } = {}) {
  return Object.freeze([
    v2Module({ name: 'staff-access', register: createStaffAccessRoutes({ credentialPool: staffAccessPool }), contract: STAFF_ACCESS_CONTRACT }),
    v2Module({ name: 'assessment-runs', register: registerAssessmentRunRoutes, contract: RUN_CONTRACT }),
    v2Module({ name: 'surveys', register: registerSurveyRoutes, contract: SURVEY_CONTRACT }),
    v2Module({ name: 'imports', register: registerImportsV2Routes, contract: IMPORTS_CONTRACT }),
    v2Module({ name: 'catalog', register: registerCatalogV2Routes, contract: CATALOG_CONTRACT }),
    v2Module({ name: 'assessments', register: registerAssessmentsV2Routes, contract: ASSESSMENTS_CONTRACT }),
    v2Module({ name: 'jobs', register: registerJobsV2Routes, contract: JOBS_CONTRACT }),
    v2Module({ name: 'recorded-infringements', register: registerRecordedInfringementRoutes, contract: INFRINGEMENT_CONTRACT }),
    v2Module({ name: 'views', register: registerViewsV2Routes, contract: VIEWS_CONTRACT }),
  ]);
}

export const V2_ROUTE_MODULES = buildV2Modules();
