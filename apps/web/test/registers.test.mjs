// SPDX-License-Identifier: Apache-2.0
//
// The register screens against the API they write to.
//
// Four things are proved here, each with a control that is made to fail:
//   1. every register route the API serves (GET, POST, PATCH) has a screen, and every route the screens
//      use exists - in both directions, so a route added to the API without a screen fails the build;
//   2. each form can send only the fields the API route accepts, read from the API source rather than copied;
//   3. a button exists only for a role that holds the permission the route checks;
//   4. the rendered screen shows an unestablished value as unestablished, offers no edit or delete, and has
//      a localized text for every key in all three languages.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const root = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const { REGISTERS, REGISTER_BY_ID, declaredRoutes, fieldPaths } = await import('../src/registers-spec.js');
const logic = await import('../src/registers-logic.js');
const { RegisterForm, RegisterRows, DocumentView, FormProblem } = await import('../src/Registers.jsx');
const { catalogs, translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');
const { registerCopyKeys } = await import('../src/registers-copy.js');

const appSource = read('apps/api/src/app.mjs');
const serviceSources = [
  'apps/api/src/operator-service.mjs', 'apps/api/src/substance-service.mjs', 'apps/api/src/corrective-measures-service.mjs',
  'apps/api/src/operator-duties-service.mjs', 'apps/api/src/packaging-markets-service.mjs',
  'apps/api/src/producer-facts-service.mjs', 'apps/api/src/substances-of-concern-service.mjs', 'apps/api/src/restricted-formats-service.mjs',
  'packages/dossier/src/technical-documentation.mjs', 'packages/dossier/src/declaration-of-conformity.mjs', 'packages/packaging-master/src/index.mjs',
  // The route modules mounted through `createApp({ routeModules })` and the closed value sets they and the domain package hold.
  'apps/api/src/epr-registers.mjs', 'apps/api/src/reuse-systems-service.mjs', 'apps/api/src/minimisation-service.mjs', 'apps/api/src/site-duties-service.mjs',
  'apps/api/src/reuse-targets-service.mjs', 'apps/api/src/obligation-records-service.mjs', 'apps/api/src/derogation-facts-service.mjs', 'packages/packaging-master/src/derogations.mjs', 'packages/packaging-master/src/statements.mjs', 'packages/packaging-master/src/epr.mjs', 'packages/packaging-master/src/reuse-systems.mjs',
  'packages/packaging-master/src/minimisation.mjs', 'packages/packaging-master/src/site-duties.mjs', 'packages/packaging-master/src/reuse-targets.mjs',
  // Migrations 090-096: the registration records of Article 44, compostability, plants, re-use counts and their closed value sets.
  'apps/api/src/epr-registration-registers.mjs', 'packages/packaging-master/src/epr-registration.mjs', 'apps/api/src/compostability-service.mjs',
  'apps/api/src/recycled-content-plants-service.mjs', 'apps/api/src/reuse-counts-service.mjs', 'packages/packaging-master/src/reuse-counts.mjs',
  'apps/api/src/declared-records-service.mjs', 'packages/packaging-master/src/declared-records.mjs',
  'apps/api/src/awaiting-act-records-service.mjs', 'packages/packaging-master/src/awaiting-act-records.mjs',
  'apps/api/src/act-independent-records-service.mjs', 'packages/packaging-master/src/act-independent-records.mjs',
  'packages/packaging-master/src/claim-minimums.mjs',
].map(read);
const allApiSource = [appSource, ...serviceSources].join('\n');

// The registers of the route modules are read from the API modules themselves: each `defineRegister` object exposes its fields.
const { ROUTE_MODULES } = await import(new URL('apps/api/src/route-modules.mjs', root));
const { EPR_REGISTERS } = await import(new URL('apps/api/src/epr-registers.mjs', root));
const { REUSE_SYSTEM_REGISTERS } = await import(new URL('apps/api/src/reuse-systems-service.mjs', root));
const { MINIMISATION_REGISTERS } = await import(new URL('apps/api/src/minimisation-service.mjs', root));
const { SITE_REGISTERS } = await import(new URL('apps/api/src/site-duties-service.mjs', root));
const { TRANSPORT_REGISTERS } = await import(new URL('apps/api/src/reuse-targets-service.mjs', root));
const OBLIGATIONS = await import(new URL('apps/api/src/obligation-records-service.mjs', root));
const DEROGATION = await import(new URL('apps/api/src/derogation-facts-service.mjs', root));
const AWAITING = await import(new URL('apps/api/src/awaiting-act-records-service.mjs', root));
const INDEPENDENT = await import(new URL('apps/api/src/act-independent-records-service.mjs', root));
const DECLARED = await import(new URL('apps/api/src/declared-records-service.mjs', root));
const REGISTRATION = await import(new URL('apps/api/src/epr-registration-registers.mjs', root));
const COMPOST = await import(new URL('apps/api/src/compostability-service.mjs', root));
const PLANTS = await import(new URL('apps/api/src/recycled-content-plants-service.mjs', root));
const COUNTS = await import(new URL('apps/api/src/reuse-counts-service.mjs', root));
const fieldsOf = (api) => [...new Set([...api.fields.map((field) => field.name), 'supersedesId'])];

// The routes the modules register, recorded by handing each module a stand-in for the application.
function moduleRoutes() {
  const found = new Set();
  const record = (method) => (path) => { found.add(`${method} ${path}`); };
  const app = { get: record('GET'), post: record('POST'), put: record('PUT'), patch: record('PATCH'), delete: record('DELETE') };
  const next = () => (_request, _response, proceed) => proceed?.();
  const deps = {
    express: { json: next, raw: next, text: next }, pool: {}, rateLimit: next, asyncRoute: (handler) => handler, requirePermission: next, requirePkgId: next,
    requireUuid: next, isAllowed: () => true, withTenantTransaction: async () => ({}), parsePagination: () => ({}), scopeToOwn: () => ({}),
  };
  for (const registerModule of ROUTE_MODULES) registerModule(app, deps);
  return found;
}

// ---- 1. routes ----------------------------------------------------------------------------------------
// PUT and DELETE on a register answer 405 on purpose; they are refusals, not screens.
// The routes of the contract (docs/api/openapi-v2.json) in the families the register screens use, written the way the screens write them
// (`:id`, not `{id}`). PUT and DELETE of an append-only register answer 405 and are not screens.
const contract = JSON.parse(read('docs/api/openapi-v2.json'));
const REGISTER_FAMILY = /^\/v2\/(?:economic-operators|reuse-systems|national-producer-registers|epr-simplified-thresholds|packaging\/\{id\}\/|components\/\{id\}\/)/u;
const apiRoutes = () => new Set(Object.entries(contract.paths)
  .filter(([path]) => REGISTER_FAMILY.test(path))
  .flatMap(([path, item]) => Object.keys(item).filter((method) => /^(get|post|patch)$/u.test(method)).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/gu, ':$1')}`)));

// Every route of the contract, for the check that a screen calls nothing the contract does not have.
const contractRoutes = () => new Set(Object.entries(contract.paths).flatMap(([path, item]) => Object.keys(item).filter((method) => /^(get|post|patch|put|delete)$/u.test(method)).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/gu, ':$1')}`)));

test('every register route the API serves has a screen, and every route a screen uses exists', () => {
  const api = apiRoutes();
  const screens = declaredRoutes();
  const withoutScreen = [...api].filter((route) => !screens.has(route));
  const served = contractRoutes();
  const withoutRoute = [...screens].filter((route) => !served.has(route));
  assert.deepEqual(withoutScreen, [], 'API routes with no screen');
  assert.deepEqual(withoutRoute, [], 'screen routes that the API does not serve');
  const writes = [...api].filter((route) => !route.startsWith('GET '));
  console.log(`REGISTER_ROUTES screens=${[...api].filter((route) => screens.has(route)).length} api=${api.size} (write=${writes.length}, read=${api.size - writes.length})`);
});

test('control: a route added to the API without a screen is caught', () => {
  const api = apiRoutes();
  api.add('POST /v2/packaging/:id/change-log-extra');
  const screens = declaredRoutes();
  assert.ok([...api].filter((route) => !screens.has(route)).includes('POST /v2/packaging/:id/change-log-extra'));
});

// ---- 2. fields ----------------------------------------------------------------------------------------
function constantList(name) {
  const match = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`, 'u').exec(allApiSource);
  assert.ok(match, `${name} is declared in the API source`);
  const names = [];
  for (const part of match[1].split(',').map((item) => item.trim()).filter(Boolean)) {
    if (part.startsWith('...')) names.push(...constantList(part.slice(3)));
    else names.push(part.replaceAll("'", ''));
  }
  return names;
}
// The fields of a register built by `defineRegister` (migrations 057 to 061): the names inside its `fields: [ ... ]`,
// plus the correction link every such register accepts.
function definedFields(variable) {
  const start = allApiSource.indexOf(`export const ${variable} = defineRegister(`);
  assert.notEqual(start, -1, `${variable} is defined in the API source`);
  const open = allApiSource.indexOf('fields: [', start);
  const close = allApiSource.indexOf('\n  ],', open);
  const names = [...allApiSource.slice(open, close).matchAll(/(?:\{ name: '|feature\(')(\w+)'/gu)].map((match) => match[1]);
  return [...new Set([...names, 'supersedesId'])];
}
function annexList(index) {
  const calls = [...appSource.matchAll(/annexBody\(body, (\[[\s\S]*?\])\)/gu)];
  return [...calls[index][1].matchAll(/'(\w+)'/gu)].map((match) => match[1]);
}
function frozenKeys(name) {
  const match = new RegExp(`const ${name} = Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\);`, 'u').exec(allApiSource);
  assert.ok(match, `${name} is declared`);
  return [...match[1].matchAll(/^\s+(\w+):/gmu)].map((item) => item[1]);
}

// register id -> the names the route accepts at the top level, and below a group
const ACCEPTED = {
  operators: { top: () => constantList('OPERATOR_FIELDS'), below: { address: () => constantList('ADDRESS_FIELDS') } },
  'operator-roles': { top: () => constantList('ROLE_FIELDS'), below: { mandate: () => constantList('MANDATE_FIELDS') } },
  'operator-mandates': { top: () => constantList('MANDATE_FIELDS') },
  'contact-point': { top: () => ['singlePointOfContact'] },
  'packaging-operators': { top: () => constantList('LINK_FIELDS') },
  'chain-of-custody': { top: () => constantList('CUSTODY_FIELDS') },
  markets: { top: () => constantList('MARKET_FIELDS') },
  identification: { top: () => constantList('IDENTIFICATION_FIELDS') },
  'substance-facts': { top: () => constantList('FACT_FIELDS') },
  'heavy-metals': { top: () => constantList('HEAVY_METAL_FIELDS') },
  pfas: { top: () => constantList('PFAS_FIELDS') },
  claims: { top: () => constantList('CLAIM_FIELDS') },
  'claims-reviews': { top: () => [] },
  'deemed-manufacturer-facts': { top: () => definedFields('deemedManufacturerFacts') },
  'micro-enterprise-statements': { top: () => definedFields('microEnterpriseStatements') },
  'epr-references': { top: () => definedFields('eprReferences') },
  'beverage-bottle-fact': { top: () => ['singleUseBeverageBottle'] },
  'substances-assessments': { top: () => definedFields('substancesAssessments') },
  'substance-entries': { top: () => definedFields('substanceEntries') },
  'reuse-systems': { top: () => definedFields('reuseSystems') },
  'reuse-declarations': { top: () => definedFields('reuseDeclarations') },
  'reuse-conditions': { top: () => definedFields('reuseConditions') },
  'format-classifications': { top: () => definedFields('formatClassifications') },
  'format-derogations': { top: () => definedFields('formatDerogations') },
  'technical-documentation': { top: () => annexList(0), below: { fields: () => frozenKeys('TECHNICAL_DOCUMENTATION_FIELDS') } },
  declaration: { top: () => annexList(1), below: { fields: () => frozenKeys('DECLARATION_FIELDS') } },
  'declaration-signatures': { top: () => annexList(2) },
  'corrective-measures': { top: () => constantList('MEASURE_FIELDS') },
  'measure-notifications': { top: () => constantList('NOTIFICATION_FIELDS') },
  'authority-requests': { top: () => constantList('REQUEST_FIELDS') },
  'authority-responses': { top: () => constantList('RESPONSE_FIELDS') },
  'operator-verifications': { top: () => constantList('VERIFICATION_FIELDS') },
  'change-log': { top: () => constantList('CHANGE_FIELDS') },
  'epr-categories': { top: () => fieldsOf(EPR_REGISTERS.eprCategories) },
  'market-quantities': { top: () => fieldsOf(EPR_REGISTERS.eprQuantities) },
  'epr-status': { top: () => fieldsOf(EPR_REGISTERS.producerStatus) },
  'national-producer-registers': { top: () => fieldsOf(REGISTRATION.nationalProducerRegisters) },
  'epr-simplified-thresholds': { top: () => fieldsOf(REGISTRATION.simplifiedThresholdFacts) },
  'epr-report-submissions': { top: () => fieldsOf(REGISTRATION.eprReportSubmissions) },
  'art91-formats': { top: () => fieldsOf(COMPOST.art91Formats) },
  'industrial-compostability': { top: () => fieldsOf(COMPOST.industrialCompostability) },
  'home-composting': { top: () => fieldsOf(COMPOST.homeCompostability) },
  'home-composting-requirements': { top: () => fieldsOf(COMPOST.homeCompostingRequirements) },
  'manufacturing-plants': { top: () => fieldsOf(PLANTS.manufacturingPlants) },
  'plant-production': { top: () => fieldsOf(PLANTS.plantProduction) },
  'transport-annual-units': { top: () => fieldsOf(COUNTS.transportAnnualUnits) },
  'beverage-sales': { top: () => fieldsOf(COUNTS.beverageSales) },
  'final-distributor-facts': { top: () => fieldsOf(COUNTS.finalDistributorFacts) },
  'epr-mandates': { top: () => fieldsOf(EPR_REGISTERS.eprMandates) },
  'epr-data-transfers': { top: () => fieldsOf(EPR_REGISTERS.eprTransfers) },
  'epr-end-user-information': { top: () => fieldsOf(EPR_REGISTERS.endUserInformation) },
  'reuse-system-facts': { top: () => fieldsOf(REUSE_SYSTEM_REGISTERS.reuseSystemFacts) },
  'reuse-system-markets': { top: () => fieldsOf(REUSE_SYSTEM_REGISTERS.reuseSystemMarkets) },
  'reuse-system-requirements': { top: () => fieldsOf(REUSE_SYSTEM_REGISTERS.reuseSystemRequirements) },
  'reuse-system-confirmations': { top: () => fieldsOf(REUSE_SYSTEM_REGISTERS.reuseSystemConfirmations) },
  'minimisation-assessments': { top: () => fieldsOf(MINIMISATION_REGISTERS.minimisationAssessments) },
  'minimisation-criteria': { top: () => fieldsOf(MINIMISATION_REGISTERS.minimisationCriteria) },
  'distribution-sites': { top: () => fieldsOf(SITE_REGISTERS.distributionSites) },
  'site-duty-statements': { top: () => fieldsOf(SITE_REGISTERS.siteDutyStatements) },
  'transport-classifications': { top: () => fieldsOf(TRANSPORT_REGISTERS.transportClassifications) },
  'own-name-arrangements': { top: () => fieldsOf(OBLIGATIONS.packagingOwnNameArrangements) },
  'importer-retention-records': { top: () => fieldsOf(OBLIGATIONS.importerRetentionRecords) },
  'recipient-completeness-statements': { top: () => fieldsOf(OBLIGATIONS.chainRecipientCompletenessStatements) },
  'epr-authorisations': { top: () => fieldsOf(OBLIGATIONS.eprAuthorisations) },
  'epr-authorisation-changes': { top: () => fieldsOf(OBLIGATIONS.eprAuthorisationChangeNotifications) },
  'epr-change-notifications': { top: () => fieldsOf(DEROGATION.eprRegistrationChangeNotifications) },
  'heavy-metal-derogation-facts': { top: () => fieldsOf(DEROGATION.heavyMetalDerogationFacts) },
  'exemption-facts': { top: () => fieldsOf(DEROGATION.exemptionFacts) },
  statements: { top: () => fieldsOf(DEROGATION.packagingStatements) },
  'annex-vii-exclusions': { top: () => fieldsOf(DEROGATION.annexViiElementExclusions) },
  'innovative-notification': { top: () => fieldsOf(DEROGATION.innovativePackagingNotifications) },
  'directive-2019-904': { top: () => fieldsOf(DEROGATION.directive2019904PartBClassifications) },
  'substance-report-links': { top: () => fieldsOf(DECLARED.substanceResultReportLinks) },
  'language-records': { top: () => fieldsOf(DECLARED.packagingLanguageRecords) },
  'component-kinds': { top: () => fieldsOf(PLANTS.componentKinds) },
  'recycled-origins': { top: () => fieldsOf(PLANTS.recycledOrigins) },
  'recycling-design': { top: () => fieldsOf(AWAITING.recyclingDesignStatements) },
  'recycling-process': { top: () => fieldsOf(AWAITING.recyclingProcessStatements) },
  'beverage-sales-parts': { top: () => fieldsOf(AWAITING.beverageSalesParts) },
  'distributor-pools': { top: () => fieldsOf(AWAITING.distributorPools) },
  'distributor-pool-members': { top: () => fieldsOf(AWAITING.distributorPoolMembers) },
  'reuse-reports': { top: () => fieldsOf(AWAITING.reuseReportSubmissions) },
  'producer-draft-particulars': { top: () => fieldsOf(AWAITING.producerDraftParticulars) },
  'draft-report-categories': { top: () => fieldsOf(AWAITING.draftReportCategories) },
  'component-separability': { top: () => fieldsOf(INDEPENDENT.componentSeparabilityStatements) },
  'label-statements': { top: () => fieldsOf(INDEPENDENT.packagingLabelStatements) },
  'data-carriers': { top: () => fieldsOf(INDEPENDENT.packagingDataCarriers) },
  'sales-area-exemptions': { top: () => fieldsOf(INDEPENDENT.salesAreaExemptionStatements) },
  'packaging-marks': { top: () => fieldsOf(DECLARED.packagingMarks) },
  'innovative-decisions': { top: () => fieldsOf(DECLARED.innovativePackagingDecisions) },
};

const topLevel = (fields) => fields.map((field) => field.name);

test('every form sends only fields its API route accepts (and offers each of them)', () => {
  for (const register of REGISTERS) {
    if (!register.write) continue;
    const accepted = ACCEPTED[register.id];
    assert.ok(accepted, `${register.id}: the test knows which API list governs it`);
    const apiTop = accepted.top();
    const screenTop = topLevel(register.write.fields);
    const extra = screenTop.filter((name) => !apiTop.includes(name));
    assert.deepEqual(extra, [], `${register.id}: fields the API refuses`);
    // A field the API accepts and the screen cannot send is data a user without an API client cannot enter.
    const missing = apiTop.filter((name) => !screenTop.includes(name));
    assert.deepEqual(missing, [], `${register.id}: API fields with no input`);
    for (const [group, names] of Object.entries(accepted.below || {})) {
      const field = register.write.fields.find((item) => item.name === group);
      assert.ok(field, `${register.id}.${group} exists`);
      assert.deepEqual(topLevel(field.fields).filter((name) => !names().includes(name)), [], `${register.id}.${group}: fields the API refuses`);
      assert.deepEqual(names().filter((name) => !topLevel(field.fields).includes(name)), [], `${register.id}.${group}: API fields with no input`);
    }
  }
  for (const action of REGISTERS.flatMap((register) => register.actions || [])) {
    assert.deepEqual(topLevel(action.fields), ['reason'], 'withdrawal sends the reason and nothing else');
  }
});

test('control: a field the API does not accept is detected, in the spec and in a payload', () => {
  const accepted = constantList('MARKET_FIELDS');
  const mutated = [...topLevel(REGISTER_BY_ID.get('markets').write.fields), 'tenantId'];
  assert.deepEqual(mutated.filter((name) => !accepted.includes(name)), ['tenantId']);
  const markets = REGISTER_BY_ID.get('markets').write;
  assert.deepEqual(logic.unknownPaths(markets, { countryCode: 'DE', tenantId: 'x' }), ['tenantId']);
  assert.throws(() => logic.assertSendable(markets, { countryCode: 'DE', tenantId: 'x' }));
  assert.doesNotThrow(() => logic.assertSendable(markets, { countryCode: 'DE' }));
});

test('every enum offered by a form is a value the API source knows', () => {
  const seen = new Set();
  const walk = (fields) => fields.forEach((field) => {
    if (field.options) field.options.forEach((value) => seen.add(value));
    if (field.optionsBy || field.optionsMap) Object.values(field.optionsMap || {}).flat().forEach((value) => seen.add(value));
    if (field.fields) walk(field.fields);
  });
  for (const register of REGISTERS) {
    walk(register.write?.fields || []);
    for (const action of register.actions || []) walk(action.fields);
  }
  assert.ok(seen.size > 40, 'the forms offer closed value sets');
  // The six rows of Annex V are numbers the API takes as integers; they are not words to look for in its source.
  const unknown = [...seen].filter((value) => !/^\d+$/u.test(value)).filter((value) => !(allApiSource.includes(`'${value}'`) || allApiSource.includes(`  ${value}:`)));
  assert.deepEqual(unknown, [], 'values offered by a form and unknown to the API');
});

// ---- 3. permissions -------------------------------------------------------------------------------------------------
test('the permission a form needs is the permission the route checks', () => {
  // The permission the contract names for a route (`x-openppwr-permission`), keyed the way the screens write the route.
  const checked = new Map();
  for (const [path, item] of Object.entries(contract.paths)) {
    for (const method of ['post', 'patch']) {
      const permission = item[method]?.['x-openppwr-permission'];
      if (typeof permission === 'string') checked.set(`${method.toUpperCase()} ${path.replace(/\{(\w+)\}/gu, ':$1')}`, permission);
    }
  }
  let compared = 0;
  const forms = [];
  for (const register of REGISTERS) {
    if (register.write) forms.push([register.write.method, register.write.route, register.write.permission]);
    for (const action of register.actions || []) forms.push([action.method, action.route, action.permission]);
  }
  for (const [method, route, permission] of forms) {
    const actual = checked.get(`${method} ${route}`);
    if (actual === undefined) continue;
    assert.equal(permission, actual, `${method} ${route}`);
    compared += 1;
  }
  assert.ok(compared >= 20, `compared ${compared} write routes against the API guard`);
});

const FORM_PROPS = {
  t: (key) => translate('en', key), locale: 'en', operators: [], problem: null, saving: false, busy: false, signedOut: false,
  missingTarget: false, correctingRow: null, onChange() {}, onSubmit() {}, onCancelCorrection() {}, idBase: 'markets',
};
const render = (element) => renderToStaticMarkup(element);

test('a form button is locked with a stated reason when signed out or a target is missing, never silently', () => {
  const markets = REGISTER_BY_ID.get('markets').write;
  const base = { ...FORM_PROPS, form: markets, values: logic.emptyValues(markets.fields) };
  const open = render(createElement(RegisterForm, base));
  assert.doesNotMatch(open, /<button[^>]*disabled/u);
  const noTarget = render(createElement(RegisterForm, { ...base, missingTarget: true }));
  assert.match(noTarget, /disabled/u);
  assert.match(noTarget, /Select what to record this entry for first\./u);
});

// ---- 4. what the rendered screen says --------------------------------------------------------------------------------------
test('unestablished values read as unestablished, never as 0 or no', () => {
  const register = REGISTER_BY_ID.get('heavy-metals');
  const rows = [
    { id: '11111111-1111-4111-8111-111111111111', componentId: 'c1', metal: 'lead', value: null, valueUnit: 'mg/kg', valueQualifier: 'below_detection_limit', detectionLimit: 5, measuredOn: '2026-01-01', superseded: false },
    { id: '22222222-2222-4222-8222-222222222222', componentId: 'c2', metal: 'lead', value: null, valueUnit: null, valueQualifier: null, detectionLimit: null, measuredOn: '2026-01-01', superseded: false },
  ];
  const html = render(createElement(RegisterRows, { t: FORM_PROPS.t, locale: 'en', register, rows, operators: [], actions: null, busy: false }));
  assert.match(html, /below the detection limit of 5 mg\/kg/u);
  assert.match(html, /Not established/u);
  assert.doesNotMatch(html, />0</u);
  const contact = REGISTER_BY_ID.get('contact-point');
  const tri = render(createElement(RegisterRows, { t: FORM_PROPS.t, locale: 'en', register: contact, rows: [{ id: '33333333-3333-4333-8333-333333333333', singlePointOfContact: null, createdAt: '2026-01-01T00:00:00Z', superseded: false }], operators: [], actions: null, busy: false }));
  assert.match(tri, /Not established/u);
  assert.doesNotMatch(tri, />No</u);
});

test('a three-state field has three states, and a PATCH field a fourth', () => {
  const contact = REGISTER_BY_ID.get('contact-point').write;
  const html = render(createElement(RegisterForm, { ...FORM_PROPS, form: contact, values: logic.emptyValues(contact.fields), idBase: 'contact-point' }));
  // The contact point statement is required, so the empty entry reads "Select…" rather than offering a silent "not established".
  for (const text of ['Select…', 'Yes', 'No']) assert.match(html, new RegExp(`<option[^>]*>${text}</option>`, 'u'));
  const optional = REGISTER_BY_ID.get('epr-references').write;
  const optionalHtml = render(createElement(RegisterForm, { ...FORM_PROPS, form: optional, values: logic.emptyValues(optional.fields), idBase: 'epr-references' }));
  for (const text of ['Not established', 'Yes', 'No']) assert.match(optionalHtml, new RegExp(`<option[^>]*>${text}</option>`, 'u'));
  const facts = REGISTER_BY_ID.get('substance-facts').write;
  const patch = render(createElement(RegisterForm, { ...FORM_PROPS, form: facts, values: logic.emptyValues(facts.fields), idBase: 'substance-facts' }));
  assert.match(patch, /<option[^>]*>Leave unchanged<\/option>/u);
  assert.match(patch, /<option[^>]*>Not established<\/option>/u);
  // An empty tri field is omitted from the payload: not established is the absence of a statement.
  assert.deepEqual(logic.buildPayload(contact, logic.emptyValues(contact.fields)).payload, {});
  assert.deepEqual(logic.buildPayload(contact, { singlePointOfContact: 'false' }).payload, { singlePointOfContact: false });
  assert.deepEqual(logic.buildPayload(facts, { ...logic.emptyValues(facts.fields), foodContact: 'null' }).payload, { foodContact: null });
});

test('the forms are append-only: no edit or delete control, a correction names what it replaces', () => {
  const rows = [{ id: '44444444-4444-4444-8444-444444444444', countryCode: 'DE', marketRole: 'first_market', firstMadeAvailableOn: '2026-01-01', withdrawnOn: null, origin: 'recorded', superseded: false }];
  const markets = REGISTER_BY_ID.get('markets');
  const html = render(createElement(RegisterRows, { t: FORM_PROPS.t, locale: 'en', register: markets, rows, operators: [], actions: { onCorrect() {} }, busy: false }));
  assert.match(html, /Record a correction/u);
  assert.doesNotMatch(html, /\b(Edit|Delete|Remove|Update)\b/u);
  const prefill = logic.prefillCorrection(markets.write, rows[0]);
  assert.equal(prefill.supersedesId, rows[0].id);
  assert.equal(prefill.countryCode, 'DE');
  // A replaced entry offers no further correction; only the standing one can be replaced.
  const replaced = render(createElement(RegisterRows, { t: FORM_PROPS.t, locale: 'en', register: markets, rows: [{ ...rows[0], superseded: true }], operators: [], actions: { onCorrect() {} }, busy: false }));
  assert.doesNotMatch(replaced, /Record a correction/u);
  const sources = [read('apps/web/src/Registers.jsx'), read('apps/web/src/registers-logic.js')].join('\n');
  assert.doesNotMatch(sources, /method:\s*'(PUT|DELETE)'/u);
  assert.doesNotMatch(sources, /\bdisabled\s*=/u, 'a control is disabled only through Locked, which states why');
});

test('required fields are named, empty is not sent as zero, and unknown input never reaches the payload', () => {
  const markets = REGISTER_BY_ID.get('markets').write;
  const result = logic.buildPayload(markets, logic.emptyValues(markets.fields));
  assert.deepEqual(result.missing, ['countryCode']);
  const metals = REGISTER_BY_ID.get('heavy-metals').write;
  const filled = logic.buildPayload(metals, { ...logic.emptyValues(metals.fields), componentId: 'c', metal: 'lead', valueQualifier: 'below_detection_limit', detectionLimit: '5', valueUnit: 'mg/kg' });
  assert.equal('value' in filled.payload, false, 'an unentered value is absent, not 0');
  assert.equal(filled.payload.detectionLimit, 5);
  assert.deepEqual(logic.buildPayload(metals, { ...logic.emptyValues(metals.fields), value: 'abc' }).invalid, ['value']);
});

test('API refusals are explained at the form, in the screen language, by code family', () => {
  const cases = [
    [{ status: 400, code: 'PACKAGING_MARKET_FIELD_REQUIRED' }, 'regErrRequired'],
    [{ status: 400, code: 'OPERATOR_FIELD_UNKNOWN' }, 'regErrUnknownField'],
    [{ status: 409, code: 'PACKAGING_MARKET_ALREADY_SUPERSEDED' }, 'regErrExists'],
    [{ status: 405, code: 'OPERATOR_REGISTER_IMMUTABLE' }, 'regErrImmutable'],
    [{ status: 403, code: 'FORBIDDEN' }, 'regErrPermission'],
    [{ status: 401, code: 'UNAUTHENTICATED' }, 'regErrSession'],
    [{ status: null, code: 'CLIENT_NETWORK_ERROR' }, 'regErrNetwork'],
    [{ status: 500, code: 'INTERNAL' }, 'regErrServer'],
  ];
  for (const [error, key] of cases) assert.equal(logic.refusalKey(error), key, JSON.stringify(error));
  const refusal = logic.describeRefusal({ status: 400, code: 'PACKAGING_MARKET_FIELD_REQUIRED', correlationId: 'abc-123', body: { error: { message: 'Field "countryCode" is missing.' } } });
  for (const locale of SUPPORTED_LOCALES) {
    const html = render(createElement(FormProblem, { t: (key) => translate(locale, key), locale, problem: { kind: 'refused', ...refusal } }));
    assert.match(html, /role="alert"/u);
    assert.match(html, /abc-123/u);
    assert.doesNotMatch(html, /Field &quot;countryCode&quot; is missing/u, 'the server text is not shown; the screen speaks its own language');
  }
  const pl = render(createElement(FormProblem, { t: (key) => translate('pl', key), locale: 'pl', problem: { kind: 'refused', ...refusal } }));
  assert.match(pl, /Brakuje pola/u);
});

test('a generated document shows the review marker the API sent, and an unsigned declaration says so', () => {
  const register = REGISTER_BY_ID.get('declaration');
  const doc = { status: 'INCOMPLETE', version: 2, gaps: [{ ref: 'X', label: 'Declaration number' }], text: 'Text', regulatoryReview: 'MARKER-FROM-API', signature: { state: 'NONE' }, locale: 'de' };
  const html = render(createElement(DocumentView, { t: (key) => translate('de', key), locale: 'de', register, state: { doc } }));
  assert.match(html, /MARKER-FROM-API/u);
  assert.match(html, /Für diese Version ist keine Unterschrift erfasst\./u);
  assert.match(html, /Declaration number/u);
  const none = render(createElement(DocumentView, { t: FORM_PROPS.t, locale: 'en', register, state: { doc: null } }));
  assert.match(none, /Nothing is recorded for this packaging yet\./u);
});

// Units are symbols (mg/kg, ppb) and are shown as the report wrote them; they are not translated.
const UNIT_SYMBOLS = new Set(['mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass'].map((unit) => `rv_${unit}`));

test('every register has a name, a description and a group in all three languages, and every field a label', () => {
  const keys = new Set();
  const labelled = (fields) => fields.filter((field) => !field.hidden).forEach((field) => { keys.add(`rf_${field.name}`); if (field.fields) labelled(field.fields); if (field.options) field.options.forEach((value) => keys.add(`rv_${value}`)); });
  for (const register of REGISTERS) {
    const id = register.id.replaceAll('-', '_');
    keys.add(`rg_${id}`); keys.add(`rgHelp_${id}`); keys.add(`rgGroup_${register.group}`);
    (register.columns || []).forEach((column) => keys.add(`rf_${column.name}`));
    labelled(register.write?.fields || []);
    (register.actions || []).forEach((action) => labelled(action.fields));
  }
  const walkOptions = (fields) => fields.forEach((field) => { Object.values(field.optionsMap || {}).flat().forEach((value) => keys.add(`rv_${value}`)); if (field.fields) walkOptions(field.fields); });
  REGISTERS.forEach((register) => walkOptions(register.write?.fields || []));
  for (const locale of SUPPORTED_LOCALES) {
    const missing = [...keys].filter((key) => !(key in catalogs[locale]) && !UNIT_SYMBOLS.has(key));
    assert.deepEqual(missing, [], `${locale}: keys with no text`);
  }
  for (const key of registerCopyKeys) for (const locale of SUPPORTED_LOCALES) assert.ok(catalogs[locale][key], `${locale}.${key}`);
});

test('the declaration form offers the recorded technical documentation instead of asking for an identifier', () => {
  const form = REGISTER_BY_ID.get('declaration').write;
  const documentations = [{ id: '66666666-6666-4666-8666-666666666666', label: 'Technical documentation, version 3 (66666666…)' }];
  const html = render(createElement(RegisterForm, { ...FORM_PROPS, form, values: logic.emptyValues(form.fields), choices: { documentation: documentations }, idBase: 'declaration' }));
  assert.match(html, /<select[^>]*id="declaration-documentationId"/u);
  assert.match(html, /Technical documentation, version 3 \(66666666…?/u);
  // Control: with nothing recorded the list is empty and only the "choose" entry remains, so nothing is invented.
  const none = render(createElement(RegisterForm, { ...FORM_PROPS, form, values: logic.emptyValues(form.fields), choices: {}, idBase: 'declaration' }));
  assert.doesNotMatch(none, /Technical documentation, version/u);
  // It is still sent as the plain identifier the API accepts.
  assert.deepEqual(logic.buildPayload(form, { ...logic.emptyValues(form.fields), documentationId: documentations[0].id }).payload.documentationId, documentations[0].id);
});

test('a format class form shows and sends only the features of the chosen row; the others stay unestablished', () => {
  const form = REGISTER_BY_ID.get('format-classifications').write;
  const base = logic.emptyValues(form.fields);
  const noClass = render(createElement(RegisterForm, { ...FORM_PROPS, form, values: base, idBase: 'format-classifications' }));
  assert.doesNotMatch(noClass, /Wall thickness|Grouped for a convenience purchase/u, 'no feature is asked before a row is chosen');
  const row6 = { ...base, formatClass: 'annex_v_6_very_lightweight_carrier_bag', wallThicknessMicrons: '15', requiredForHygiene: 'true', groupedForConveniencePurchase: 'true' };
  const html = render(createElement(RegisterForm, { ...FORM_PROPS, form, values: row6, idBase: 'format-classifications' }));
  assert.match(html, /Wall thickness in microns/u);
  assert.match(html, /Required for hygiene/u);
  assert.doesNotMatch(html, /Grouped for a convenience purchase|Mass of the content in grams/u, 'a feature of another row is not offered');
  const { payload } = logic.buildPayload(form, { ...row6, statedOn: '2026-12-01' });
  assert.deepEqual(payload, { formatClass: 'annex_v_6_very_lightweight_carrier_bag', statedOn: '2026-12-01', wallThicknessMicrons: 15, requiredForHygiene: true }, 'a stale value of another row is not sent');
  assert.equal('groupedForConveniencePurchase' in payload, false);
  // Control: the API refuses what the form would have sent had the rule not held.
  const leaked = { ...payload, groupedForConveniencePurchase: true };
  assert.deepEqual(logic.unknownPaths(form, leaked), [], 'the field is known to the API, so only the row rule keeps it out');
});

test('the derogation form asks for the fields of its kind only and never sends the computed effect', () => {
  const form = REGISTER_BY_ID.get('format-derogations').write;
  const values = { ...logic.emptyValues(form.fields), countryCode: 'fr', derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: '3', microEnterpriseOperatorId: '77777777-7777-4777-8777-777777777777', exemptionReason: 'avoid_oxidation', instrumentAdoptedOn: '2024-01-01' };
  const { payload, missing } = logic.buildPayload(form, values);
  assert.deepEqual(missing, []);
  assert.equal(payload.annexVRow, 3, 'the row goes as the integer the API takes');
  assert.equal(payload.countryCode, 'FR');
  assert.equal('exemptionReason' in payload, false);
  assert.equal('instrumentAdoptedOn' in payload, false);
  assert.equal('derogationEffect' in payload, false);
  assert.ok(!form.fields.some((field) => field.name === 'derogationEffect'));
  const point2 = logic.buildPayload(form, { ...logic.emptyValues(form.fields), countryCode: 'DE', derogationKind: 'annex_v_point_2_exemption', annexVRow: '2' });
  assert.deepEqual(point2.missing, ['exemptionReason'], 'the exemption names its reason');
});

// The German register texts follow the official wording of Regulation (EU) 2025/40. The producer of
// Article 15 is the "Erzeuger"; "Hersteller" survives only inside the extended-producer-responsibility terms.
const DE_HERSTELLER_ALLOWED = /Hersteller(?:register(?:s)?|verantwortung)/g;
const DE_FORBIDDEN = /Hersteller|Einführer|Händler|Mehrwegverpackung|Kennzeichnungselement|EU-Erklärung|zentrale Kontaktstelle/;
const deRegisterOffences = (rows) => Object.entries(rows).filter(([, text]) => DE_FORBIDDEN.test(text.replace(DE_HERSTELLER_ALLOWED, '')));
test('German register texts use Erzeuger, Importeur and Vertreiber, and Hersteller only for the producer register', async () => {
  const { registerCopy } = await import('../src/registers-copy.js');
  const exceptions = new Set(['rv_art_19_2_a_producer_registered', 'rf_producerOperatorId']);
  const rows = Object.fromEntries(Object.entries(registerCopy.de).filter(([key]) => !exceptions.has(key)));
  assert.deepEqual(deRegisterOffences(rows).map(([key]) => key), []);
  // the two approved exceptions name the manufacturer subject to extended producer responsibility (Article 19(2)(a))
  for (const key of exceptions) assert.match(registerCopy.de[key], /Hersteller/);
  // negative control: a mutated text must be caught
  assert.equal(deRegisterOffences({ x: 'Der Hersteller erklärt' }).length, 1);
  assert.equal(deRegisterOffences({ x: 'Nummer im Herstellerregister' }).length, 0);
  assert.equal(deRegisterOffences({ x: 'Prüfung des Händlers' }).length, 1);
});

// Review finding S-3: a chooser reads every page, stops at a safety limit, and says so.
test('choosers read pages until the answer carries no cursor; the safety stop reports truncation; a stale load is discarded', async () => {
  const { loadAllPages } = await import('../src/registers-logic.js');
  const server = (total, pageSize) => {
    const calls = [];
    const api = async (path) => {
      const cursor = /cursor=(\d+)/.exec(path);
      const offset = cursor ? Number(cursor[1]) : 0;
      calls.push(offset);
      const items = Array.from({ length: Math.min(pageSize, total - offset) }, (_, index) => ({ id: offset + index }));
      return { items, limit: pageSize, nextCursor: offset + items.length < total ? String(offset + items.length) : null };
    };
    return { api, calls };
  };
  const pathFor = (cursor) => `/x?limit=500${cursor ? `&cursor=${cursor}` : ''}`;

  const two = server(750, 500);
  const result = await loadAllPages(two.api, pathFor);
  assert.equal(result.items.length, 750, 'item 501 and beyond are present');
  assert.deepEqual(two.calls, [0, 500]);
  assert.equal(result.truncated, false);
  assert.equal(result.hasMore, false);

  // negative control: the safety stop fires and is reported, never silent
  const endless = server(100000, 500);
  const stopped = await loadAllPages(endless.api, pathFor, { maxPages: 3 });
  assert.equal(stopped.items.length, 1500);
  assert.equal(stopped.truncated, true);
  assert.equal(endless.calls.length, 3);

  // a change of dependencies stops the loop after the page in flight
  const stale = server(5000, 500);
  let active = true;
  const aborted = await loadAllPages(async (path) => { const body = await stale.api(path); active = false; return body; }, pathFor, { isActive: () => active });
  assert.equal(aborted.aborted, true);
  assert.equal(stale.calls.length, 1);

  // the notice exists in every language
  for (const locale of SUPPORTED_LOCALES) assert.match(catalogs[locale].regChooserTruncated, /\{count\}/);
});

// ---- Equality of value sets ------------------------------------------------------------------------------------------
// The test above proves that every value a form offers is known to the API. This one proves the other direction for every register
// whose API definition lists its allowed values: a value the API accepts and the screen does not offer cannot be chosen by a person,
// and a rule that reads it stays UNKNOWN. That is how two statement kinds went missing from the list.
test('the values a form offers equal the values the API accepts, for every register that lists them', () => {
  const definitions = {
    'own-name-arrangements': OBLIGATIONS.packagingOwnNameArrangements, 'importer-retention-records': OBLIGATIONS.importerRetentionRecords,
    'recipient-completeness-statements': OBLIGATIONS.chainRecipientCompletenessStatements, 'epr-authorisations': OBLIGATIONS.eprAuthorisations,
    'epr-authorisation-changes': OBLIGATIONS.eprAuthorisationChangeNotifications, 'epr-change-notifications': DEROGATION.eprRegistrationChangeNotifications,
    'heavy-metal-derogation-facts': DEROGATION.heavyMetalDerogationFacts, 'exemption-facts': DEROGATION.exemptionFacts, statements: DEROGATION.packagingStatements,
    'annex-vii-exclusions': DEROGATION.annexViiElementExclusions, 'innovative-notification': DEROGATION.innovativePackagingNotifications,
    'directive-2019-904': DEROGATION.directive2019904PartBClassifications,
    'substance-report-links': DECLARED.substanceResultReportLinks,
    'language-records': DECLARED.packagingLanguageRecords,
    'component-kinds': PLANTS.componentKinds,
    'recycled-origins': PLANTS.recycledOrigins,
    'recycling-design': AWAITING.recyclingDesignStatements,
    'recycling-process': AWAITING.recyclingProcessStatements,
    'beverage-sales-parts': AWAITING.beverageSalesParts,
    'distributor-pools': AWAITING.distributorPools,
    'distributor-pool-members': AWAITING.distributorPoolMembers,
    'reuse-reports': AWAITING.reuseReportSubmissions,
    'producer-draft-particulars': AWAITING.producerDraftParticulars,
    'draft-report-categories': AWAITING.draftReportCategories,
    'component-separability': INDEPENDENT.componentSeparabilityStatements,
    'label-statements': INDEPENDENT.packagingLabelStatements,
    'data-carriers': INDEPENDENT.packagingDataCarriers,
    'sales-area-exemptions': INDEPENDENT.salesAreaExemptionStatements,
    'packaging-marks': DECLARED.packagingMarks,
    'innovative-decisions': DECLARED.innovativePackagingDecisions,
    'epr-status': EPR_REGISTERS.producerStatus, 'epr-mandates': EPR_REGISTERS.eprMandates, 'epr-data-transfers': EPR_REGISTERS.eprTransfers,
    'epr-end-user-information': EPR_REGISTERS.endUserInformation, 'epr-categories': EPR_REGISTERS.eprCategories, 'market-quantities': EPR_REGISTERS.eprQuantities,
    'reuse-system-facts': REUSE_SYSTEM_REGISTERS.reuseSystemFacts, 'reuse-system-markets': REUSE_SYSTEM_REGISTERS.reuseSystemMarkets,
    'reuse-system-requirements': REUSE_SYSTEM_REGISTERS.reuseSystemRequirements, 'reuse-system-confirmations': REUSE_SYSTEM_REGISTERS.reuseSystemConfirmations,
    'minimisation-assessments': MINIMISATION_REGISTERS.minimisationAssessments, 'minimisation-criteria': MINIMISATION_REGISTERS.minimisationCriteria,
    'distribution-sites': SITE_REGISTERS.distributionSites, 'site-duty-statements': SITE_REGISTERS.siteDutyStatements,
    'transport-classifications': TRANSPORT_REGISTERS.transportClassifications,
  };
  let compared = 0;
  for (const [id, api] of Object.entries(definitions)) {
    assert.ok(api?.fields, `${id}: the API definition is found`);
    for (const field of REGISTER_BY_ID.get(id).write.fields.filter((item) => Array.isArray(item.options))) {
      const apiField = api.fields.find((item) => item.name === field.name);
      if (!apiField?.values) continue;
      assert.deepEqual([...field.options].sort(), [...apiField.values].sort(), `${id}.${field.name}: the screen and the API offer different values`);
      compared += 1;
    }
  }
  assert.ok(compared >= 20, `compared ${compared} value sets`);
  // Control: the comparison catches a missing value.
  const statements = REGISTER_BY_ID.get('statements').write.fields.find((item) => item.name === 'statementKind');
  assert.notDeepEqual(statements.options.slice(1).sort(), [...DEROGATION.packagingStatements.fields.find((item) => item.name === 'statementKind').values].sort());
});
