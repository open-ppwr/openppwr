// The route modules mounted by the production server, in one list so that the server and the start-up test
// (`apps/api/test/route-modules-wiring.integration.test.mjs`) cannot disagree about what is mounted.
//
// Adding a module here is the whole wiring step: `createApp` calls each function after every built-in route and
// before the error responder, so authentication, rate limiting, security headers and error mapping apply to the
// module's routes exactly as they do to built-in ones.

import { registerBulkRoutes } from './bulk-routes.mjs';
import { registerDerogationFactsRoutes } from './derogation-facts-service.mjs';
import { registerObligationRecordsRoutes } from './obligation-records-service.mjs';
import { registerMasterDataRoutes } from './master-data-routes.mjs';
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

export const ROUTE_MODULES = Object.freeze([
  registerEprRoutes,
  registerReuseSystemsRoutes,
  registerMinimisationRoutes,
  registerSiteDutiesRoutes,
  registerReuseTargetsRoutes,
  registerDerogationFactsRoutes,
  registerObligationRecordsRoutes,
  registerBulkRoutes,
  registerMasterDataRoutes,
  registerWorkingReportRoutes,
  registerEprRegistrationRoutes,
  registerCompostabilityRoutes,
  registerRecycledContentPlantsRoutes,
  registerReuseCountsRoutes,
  registerActCriteriaRoutes,
]);
