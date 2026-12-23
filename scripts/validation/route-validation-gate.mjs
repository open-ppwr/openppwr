// SPDX-License-Identifier: Apache-2.0
//
// Route validation property gate.
//
// The property, stated once:
//
//   No untrusted identifier reaches a database query, filesystem lookup, artifact lookup or business
//   service before successful type and format validation.
//
// This exists because the same defect was fixed three times in one session. Each fix was correct for
// the routes it touched and each test was written to match the fix rather than the property, so the
// next route repeated it. A gate that checks the property cannot be satisfied by patching instances.
//
//   node scripts/validation/route-validation-gate.mjs

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = await readFile(fileURLToPath(new URL('../../apps/api/src/app.mjs', import.meta.url)), 'utf8');
const lines = source.split('\n');
const findings = [];

// The identifier inventory. Every external identifier, its column type, and the validator that applies
// to that type. A `text` key must not be checked as a UUID — that rejects legitimate values, and it
// happened — but "not a UUID" was recorded here as `validator: null`, which exempted three routes from
// the very property this gate exists to assert. A
// textual identifier with a defined format has a validator of its own: `requireGapId`.
const INVENTORY = [
  { route: '/v1/dossiers/:id/download', param: 'id', table: 'dossier_artifacts', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/review-snapshots/:id/dossier', param: 'id', table: 'review_snapshots', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/evidence/:id/review', param: 'id', table: 'evidence_files', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/evidence/:id/download', param: 'id', table: 'evidence_files', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/scan-jobs/:id/requeue', param: 'id', table: 'scan_jobs', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/identities/:id/rotate-credential', param: 'id', table: 'identities', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/gaps/:id/assign', param: 'id', table: 'gaps', type: 'text-format', validator: 'requireGapId' },
  { route: '/v1/gaps/:id/remediate', param: 'id', table: 'gaps', type: 'text-format', validator: 'requireGapId' },
  { route: '/v1/gaps/:id/reassess', param: 'id', table: 'gaps', type: 'text-format', validator: 'requireGapId' },
  { route: '/v1/rules/:ruleId/versions/:version/withdraw', param: 'ruleId', table: 'rule_versions', type: 'text-format', validator: 'requireRule' },
  // The version segment was validated in the route from the start and was never described here. The inventory
  // was matched one entry per route, so the ruleId entry satisfied the check and the second parameter went
  // unexamined for as long as the gate has existed. The code was right; the measurement was incomplete.
  { route: '/v1/rules/:ruleId/versions/:version/withdraw', param: 'version', table: 'rule_versions', type: 'text-format', validator: 'requireRule' },
  // Article 15(8) and 15(10). The packaging key is the author-chosen text every packaging route uses; the
  // measure and request keys are generated UUIDs, so each is checked as what it is rather than as what the
  // first segment of the path happens to be.
  { route: '/v1/packaging/:id/corrective-measures', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/corrective-measures/:measureId/notifications', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/corrective-measures/:measureId/notifications', param: 'measureId', table: 'corrective_measures', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/packaging/:id/authority-requests', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/authority-requests/:requestId/responses', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/authority-requests/:requestId/responses', param: 'requestId', table: 'authority_requests', type: 'uuid', validator: 'requireUuid' },
  // Article 18(2), 19(2) and 15(4): collections only, so the packaging key is the one parameter.
  { route: '/v1/packaging/:id/operator-verifications', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/change-log', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  // Migration 056: the markets of one packaging, a collection like the two above.
  { route: '/v1/packaging/:id/markets', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  // Migrations 057 to 061: the append-only registers. Collections only, so the packaging (or operator) key is the one
  // parameter, except the entries of one substances assessment, which carry the assessment key as well.
  { route: '/v1/packaging/:id/deemed-manufacturer-facts', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/reuse-declarations', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/reuse-conditions', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/epr-references', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/beverage-bottle-fact', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/substances-assessments', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/format-classifications', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/format-derogations', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/substances-assessments/:assessmentId/items', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/substances-assessments/:assessmentId/items', param: 'assessmentId', table: 'substances_of_concern_assessments', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/economic-operators/:id/micro-enterprise-statements', param: 'id', table: 'economic_operators', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/economic-operators/:id/roles', param: 'id', table: 'economic_operators', type: 'uuid', validator: 'requireUuid' },
  // Migration 087: a document delivered straight to a packaging or to an economic operator, the same upload as /v1/evidence.
  { route: '/v1/packaging/:id/documents', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/economic-operators/:id/documents', param: 'id', table: 'economic_operators', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/economic-operators/:id/mandates', param: 'id', table: 'economic_operators', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/packaging/:id/operators', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/chain-of-custody', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/environmental-claims/:claimId/withdrawal', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/environmental-claims/:claimId/withdrawal', param: 'claimId', table: 'packaging_environmental_claims', type: 'uuid', validator: 'requireUuid' },
  { route: '/v1/packaging/:id/substance-facts', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/heavy-metal-results', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/pfas-results', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/environmental-claims', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/claims-reviews', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/identification', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/economic-operators/:id/contact-point', param: 'id', table: 'economic_operators', type: 'uuid', validator: 'requireUuid' },
  // Annex VII and VIII documents (migration 049). One entry per parameter of each route, as above. The packaging
  // identifier is text, so the validator is the packaging one; the document, declaration and signature identifiers
  // are never taken from a URL - a version and a documentation identifier travel in the query or the body and are
  // validated by the annex adapter in app.mjs.
  { route: '/v1/packaging/:id/technical-documentation', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/declaration-of-conformity', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/packaging/:id/declaration-of-conformity/signatures', param: 'id', table: 'packaging', type: 'text-format', validator: 'requirePkgId' },
  { route: '/v1/catalog/:resource', param: 'resource', table: null, type: 'enum', validator: 'allowlist' },
];

const routes = [];
for (const [index, line] of lines.entries()) {
  const match = /app\.(get|post|put|patch|delete)\('([^']+)'/u.exec(line);
  if (match) routes.push({ line: index, path: match[2], method: match[1].toUpperCase() });
}

const bodyOf = (index) => {
  const position = routes.findIndex((route) => route.line === routes[index].line);
  const end = routes[position + 1]?.line ?? lines.length;
  return lines.slice(routes[position].line, end);
};

// 1. The inventory describes reality: no route with a parameter is missing from it, and no entry
// describes a route that no longer exists.
const parameterised = routes.filter((route) => route.path.includes(':'));
const parametersOf = (path) => [...path.matchAll(/:(\w+)/gu)].map((match) => match[1]);
for (const route of parameterised) {
  // Per parameter, not per route. The inventory was matched with `find` until a route appeared with two of
  // them - /v1/packaging/:id/environmental-claims/:claimId/withdrawal - and the first entry won: the gate
  // checked the packaging identifier against its validator and then demanded the same validator for the claim
  // identifier, which is a UUID. It reported two findings on correct code and had no way to express the route
  // at all. A gate that cannot describe a shape the codebase contains is not measuring that shape.
  for (const parameter of parametersOf(route.path)) {
    if (!INVENTORY.some((entry) => entry.route === route.path && entry.param === parameter)) {
      findings.push(`${route.path} takes :${parameter} and that parameter is not in the identifier inventory`);
    }
  }
}
for (const entry of INVENTORY) {
  if (!routes.some((route) => route.path === entry.route)) {
    findings.push(`the inventory describes ${entry.route}, which no longer exists`);
  }
}

// 2. Every uuid-keyed route validates, and validates before anything uses the raw value.
for (const [index, route] of routes.entries()) {
  const entries = INVENTORY.filter((candidate) => candidate.route === route.path);
  if (entries.length === 0) continue;
  const body = bodyOf(index);
  const joined = body.join('\n');

  for (const entry of entries) {
    if (entry.type !== 'uuid' && entry.type !== 'text-format') continue;
    if (!joined.includes(entry.validator)) {
      findings.push(`${route.path}: ${entry.type} key :${entry.param} with no ${entry.validator}`);
      continue;
    }
    // Position matters, and so does which parameter. A validator called below a query that already received
    // the raw value is not a validator; that exact shape shipped and returned 500 on a malformed identifier.
    // Each parameter is checked against the validator its own column type calls for, so a route carrying a
    // text-format key and a UUID key is satisfied only when both are wrapped correctly - and a route that
    // wraps one of them twice does not thereby satisfy the other.
    for (const [offset, line] of body.entries()) {
      if (line.trimStart().startsWith('//')) continue;
      for (const match of line.matchAll(new RegExp(`request\\.params\\.${entry.param}\\b`, 'gu'))) {
        const preceding = line.slice(Math.max(0, match.index - 14), match.index);
        if (!preceding.includes(`${entry.validator}(`)) {
          findings.push(`${route.path}: raw ${match[0]} used at line ${routes[index].line + offset + 1} without ${entry.validator}`);
        }
      }
    }
    // A textual key must not be checked as a UUID: it rejects every legitimate identifier. Read from the
    // parameter's own wrapping rather than from the whole body, because a route may legitimately contain a
    // requireUuid for a different parameter.
    if (entry.type === 'text-format' && joined.includes(`requireUuid(request.params.${entry.param})`)) {
      findings.push(`${route.path}: ${entry.table}.${entry.param} is text; requiring a UUID rejects legitimate identifiers`);
    }
  }
  const entry = entries[0];
  // And `validator: null` is no longer a way to opt a route out of the property.
  if (entry.type !== 'enum' && !entry.validator) {
    findings.push(`${route.path}: ${entry.table}.${entry.param} has no validator; every identifier type needs one`);
  }

  if (entry.type === 'enum') {
    // A keyed lookup is an allowlist, and a stronger one than a membership test: the parameter selects
    // a literal the codebase wrote, so an unknown key cannot produce a query at all. What must be
    // present is the refusal for the miss — without it the lookup yields undefined and the failure
    // happens somewhere less predictable.
    const reference = `request.params.${entry.param}`;
    const keyedLookup = joined.includes(`[${reference}]`);
    const membership = /allowlist|Object\.keys|\.includes\(/u.test(joined);
    if (!keyedLookup && !membership) findings.push(`${route.path}: enum parameter with no visible allowlist`);
    if (keyedLookup && !joined.includes('RESOURCE_NOT_FOUND')) {
      findings.push(`${route.path}: keyed lookup with no refusal for an unknown key`);
    }
    // The selected value must be a literal this codebase wrote, never assembled from the parameter.
    // Interpolating or concatenating the parameter into SQL is the one shape a keyed lookup rules out,
    // so it is worth asserting rather than assuming.
    if (joined.includes(`\${${reference}}`) || joined.includes(`+ ${reference}`) || joined.includes(`+${reference}`)) {
      findings.push(`${route.path}: the parameter is built into SQL rather than selecting a literal`);
    }
  }
}

// 3. The refusal is uniform. A validator that raises anything other than the ordinary not-found
// reintroduces the oracle it was added to remove.
for (const name of ['requireUuid', 'requireGapId']) {
  const validator = new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`, 'u').exec(source)?.[0] || '';
  if (!validator) {
    findings.push(`${name} is not defined in app.mjs`);
    continue;
  }
  if (!validator.includes('RESOURCE_NOT_FOUND')) findings.push(`${name} does not raise RESOURCE_NOT_FOUND`);
  if (!validator.includes('status: 404')) findings.push(`${name} does not refuse with 404`);
}

// The gap identifier pattern is anchored, bounded and case-exact. Unanchored, it would accept a
// traversal segment or a control character carrying a valid prefix; unbounded, an arbitrarily long
// value would reach the query; case-insensitive, every gap would have more than one spelling.
const gapPattern = /const GAP_ID = (\/.*\/[a-z]*);/u.exec(source)?.[1] || '';
if (!gapPattern) findings.push('the gap identifier pattern was not found');
else {
  if (!gapPattern.startsWith('/^') || !/\$\/[a-z]*$/u.test(gapPattern)) findings.push('the gap identifier pattern is not anchored at both ends');
  if (/\{\d+,\}|\+|\*/u.test(gapPattern)) findings.push('the gap identifier pattern has no upper length bound');
  if (/\/[a-z]*i[a-z]*$/u.test(gapPattern)) findings.push('the gap identifier pattern is case-insensitive, which gives every gap more than one spelling');
}

// 4. The error handler never echoes a code this codebase did not raise, and never suppresses one it
// did. Both directions failed once: a PostgreSQL SQLSTATE reached a caller, and then the fix
// flattened a deliberate 500 the caller is meant to see.
// Matched by name, not by the shape of an inline closure. The handler used to be installed as an
// anonymous `app.use((error, request, response, _next) => {…})` and this gate matched that literal text;
// when the handler was lifted to a module-level function so its tests could mount it without reaching
// into `app._router`, the gate correctly reported that it could no longer find it. The mounting is
// asserted separately, so moving the body cannot quietly leave the application without a handler.
const handler = /export function errorResponder\(error, request, response, _next\) \{[\s\S]*?\n\}/u.exec(source)?.[0] || '';
if (!handler) findings.push('the global error handler was not found');
else if (!/\n\s*app\.use\(errorResponder\);/u.test(source)) {
  findings.push('the global error handler exists but the application does not mount it');
} else {
  if (!handler.includes('Number.isInteger(Number(error.status))')) {
    findings.push('the error handler does not use an explicit status to decide whether a code is deliberate');
  }
  if (!/INTERNAL_ERROR/u.test(handler)) findings.push('the error handler has no fallback code');
  if (/status < 500 &&/u.test(handler)) {
    findings.push('the error handler keys on the status band, which flattens deliberate 500s such as EVIDENCE_INTEGRITY_MISMATCH');
  }
}

if (findings.length) {
  console.error(`ROUTE_VALIDATION_PROPERTY_FAIL findings=${findings.length}`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exitCode = 1;
} else {
  const uuidRoutes = INVENTORY.filter((entry) => entry.type === 'uuid').length;
  console.log(`ROUTE_VALIDATION_PROPERTY_PASS routes=${routes.length} parameterised=${parameterised.length} uuid_keyed=${uuidRoutes}`);
}
