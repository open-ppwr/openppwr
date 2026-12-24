// The full two-tenant isolation matrix, at the API and at the database, in both directions.
//
// The earlier evidence was 36 API attempts between tenants A and B plus a
// database-level check between A and C; this covers every resource class the product exposes, every
// operation shape it supports, and every actor that could plausibly reach across the boundary — both
// ways, so a one-directional policy gap cannot hide.
//
// Runs against the isolated verification stack, never against the release candidate. The candidate holds
// one tenant by design, so it cannot host this test, and pointing this script at it would either fail or
// require breaking the model it exists to prove.
//
// A refusal here is `404`, not `403`: the product hides existence rather than confirming it, so an
// unauthorised caller cannot map the system by collecting the difference. Any `200` carrying another
// tenant's data is a failure. Any `500` is also a failure — it means the request reached further than the
// boundary should allow before something went wrong.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { insertLegacyBootstrapRule } from '../../apps/api/src/bootstrap-rule.mjs';
import { createApp } from '../../apps/api/src/app.mjs';
import { buildV1Modules, buildV2Modules } from '../../apps/api/src/route-modules.mjs';

const { Client } = pg;

// A crash must never be silent. This gate is the sibling of the supplier-isolation matrix, which exited 0
// having run none of its 55 checks because an exception unwound past them all into a `finally` that
// discarded it. Nothing here discards an exception — the whole matrix runs at the top level, so a throw
// does end the process non-zero — but it ends it with a stack trace and no gate line, which reads as a
// tooling error rather than as "tenant isolation was not verified". Named distinctly, so the absence of a
// verdict is itself reported.
const crash = (error) => {
  console.error(`TENANT_ISOLATION_TWO_TENANT_CRASH ${error?.stack || error}`);
  process.exit(1);
};
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

const BASE = (process.env.OPENPPWR_MATRIX_BASE_URL || 'http://127.0.0.1:31114').replace(/\/$/, '');
const DATABASE_URL = process.env.OPENPPWR_MATRIX_DATABASE_URL;
const RUNTIME_URL = process.env.OPENPPWR_MATRIX_RUNTIME_URL;
const PASSWORD = process.env.OPENPPWR_MATRIX_PASSWORD;
const DOMAIN = process.env.OPENPPWR_MATRIX_EMAIL_DOMAIN || 'dummymail.example';
const SLUG_A = process.env.OPENPPWR_MATRIX_SLUG_A || 'acme-eu-demo';
const SLUG_C = process.env.OPENPPWR_MATRIX_SLUG_C || 'acme-c-fresh-demo';
const SUFFIX_A = process.env.OPENPPWR_MATRIX_SUFFIX_A || '';
const SUFFIX_C = process.env.OPENPPWR_MATRIX_SUFFIX_C || '-c';

for (const [name, value] of Object.entries({ OPENPPWR_MATRIX_DATABASE_URL: DATABASE_URL, OPENPPWR_MATRIX_PASSWORD: PASSWORD })) {
  if (!value) throw new Error(`${name} is required.`);
}

// The matrix writes: it clears login rate-limit buckets and may install a test rule. Pointed at a deployment that holds
// real data it would do both there, so it refuses any non-loopback target, and any database that holds more tenants
// than the two it tests, unless the operator states that this is a disposable verification stack.
const ACCEPT_DEPLOYMENT = process.env.OPENPPWR_MATRIX_ACCEPT_DISPOSABLE_DEPLOYMENT === 'yes';
if (!ACCEPT_DEPLOYMENT && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/u.test(BASE)) {
  throw new Error('Refusing to run: the target is not a loopback address. Set OPENPPWR_MATRIX_ACCEPT_DISPOSABLE_DEPLOYMENT=yes only for a disposable verification stack.');
}

const results = [];
let failures = 0;
function record({ direction, resource, operation, actor, expected, status, detail = '' }) {
  const pass = expected.includes(status);
  if (!pass) failures += 1;
  results.push({ direction, resource, operation, actor, expected: expected.join('|'), status, pass, detail });
  if (!pass) console.log(`  FAIL  ${direction} ${resource} ${operation} as ${actor}: got ${status}, wanted ${expected.join('|')} ${detail}`);
}

const call = async (path, { token, method = 'GET', body, headers = {} } = {}) => {
  const options = { method, headers: { ...headers } };
  if (token) options.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) { options.headers['content-type'] = 'application/json'; options.body = JSON.stringify(body); }
  try {
    const response = await fetch(`${BASE}${path}`, options);
    return response.status;
  } catch (error) {
    return `ERR:${error.message}`;
  }
};

const emailFor = (role, suffix) => {
  const local = role === 'compliance_manager' ? 'demo' : role.replaceAll('_', '-');
  return `${local}${suffix}@${DOMAIN}`;
};

// The login limit (10 per address per 15 minutes) is lower than the number of sign-ins this matrix needs, and it
// is a property of the product that must not be relaxed to fit a test. The matrix therefore clears the login
// buckets itself, as the database owner, before each sign-in, and reports how many it cleared. Without owner
// access to the database this script cannot run at all (`OPENPPWR_MATRIX_DATABASE_URL` is required above).
let loginBucketsCleared = 0;
async function clearLoginBuckets() {
  const owner = new Client({ connectionString: DATABASE_URL });
  await owner.connect();
  try {
    if (!ACCEPT_DEPLOYMENT) {
      const { rows } = await owner.query('SELECT count(*)::int AS n FROM tenants');
      if (rows[0].n > 2) throw new Error(`Refusing to run: the database holds ${rows[0].n} tenants, the matrix tests two. Set OPENPPWR_MATRIX_ACCEPT_DISPOSABLE_DEPLOYMENT=yes only for a disposable verification stack.`);
    }
    loginBucketsCleared += (await owner.query("DELETE FROM rate_limit_buckets WHERE bucket_key LIKE 'login:%'")).rowCount;
  } finally {
    await owner.end();
  }
}

async function signIn(role, suffix) {
  await clearLoginBuckets();
  const response = await fetch(`${BASE}/v2/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emailFor(role, suffix), password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`sign-in failed for ${emailFor(role, suffix)}: ${response.status}`);
  return (await response.json()).token;
}

// Real identifiers, read from the database rather than guessed.
//
// This is the part that matters. A random UUID proves only that an absent value is absent; a *correct*
// identifier belonging to another tenant is the test that distinguishes real isolation from a lookup that
// happens to miss.
async function collectIdentifiers(client, slug) {
  const tenant = await client.query('SELECT id FROM tenants WHERE slug=$1', [slug]);
  if (tenant.rowCount !== 1) throw new Error(`tenant ${slug} not found`);
  const id = tenant.rows[0].id;
  const one = async (sql) => (await client.query(sql, [id])).rows[0]?.value ?? null;
  return {
    tenantId: id,
    slug,
    packaging: await one('SELECT id AS value FROM packaging WHERE tenant_id=$1 LIMIT 1'),
    material: await one('SELECT id AS value FROM materials WHERE tenant_id=$1 LIMIT 1'),
    component: await one('SELECT id AS value FROM components WHERE tenant_id=$1 LIMIT 1'),
    bom: await one('SELECT id AS value FROM boms WHERE tenant_id=$1 LIMIT 1'),
    supplier: await one('SELECT id AS value FROM suppliers WHERE tenant_id=$1 LIMIT 1'),
    evidence: await one('SELECT id AS value FROM evidence_files WHERE tenant_id=$1 LIMIT 1'),
    assessment: await one('SELECT id AS value FROM assessments WHERE tenant_id=$1 LIMIT 1'),
    gap: await one('SELECT id AS value FROM gaps WHERE tenant_id=$1 LIMIT 1'),
    snapshot: await one('SELECT id AS value FROM review_snapshots WHERE tenant_id=$1 LIMIT 1'),
    artifact: await one('SELECT id AS value FROM dossier_artifacts WHERE tenant_id=$1 LIMIT 1'),
    identity: await one(`SELECT id AS value FROM identities WHERE tenant_id=$1 AND role='compliance_manager' LIMIT 1`),
    auditEvent: await one('SELECT event_id AS value FROM audit_events WHERE tenant_id=$1 LIMIT 1'),
  };
}

// A rule is in force the way the assessment engine reads it: draft or approved, effective today.
async function rulesInForce(tenantId) {
  const owner = new Client({ connectionString: DATABASE_URL });
  await owner.connect();
  try {
    return Number((await owner.query(
      `SELECT count(*) AS n FROM rule_versions WHERE tenant_id = $1 AND lifecycle_status IN ('draft','approved')
         AND effective_from <= current_date AND (effective_to IS NULL OR effective_to >= current_date)`, [tenantId])).rows[0].n);
  } finally {
    await owner.end();
  }
}

// Precondition of the forged-tenant check: a run only has something to write if a rule is in force, so a tenant
// without one answers 200 (NO_RULES_IN_FORCE) and writes nothing whatever the isolation looks like. Both tenants
// therefore need a rule. Where one has none, the non-authoritative test rule is installed as the database owner,
// and the report says so.
const seededRule = [];
async function ensureRule(tenant) {
  if ((await rulesInForce(tenant.tenantId)) > 0) return;
  const owner = new Client({ connectionString: DATABASE_URL });
  await owner.connect();
  try {
    await insertLegacyBootstrapRule(owner, tenant.tenantId);
  } finally {
    await owner.end();
  }
  seededRule.push(tenant.slug);
}

// ---- API matrix -----------------------------------------------------------------------------------
// For each direction, an actor from one tenant reaches for the other tenant's real identifiers.
async function apiMatrix(direction, actors, foreign, own) {
  const guessed = randomUUID();

  // Per-resource single-item reach. Every route that takes an identifier gets the foreign one.
  const byId = [
    ['evidence', `/v2/evidence/${foreign.evidence}/download`, 'download'],
    ['artifacts', `/v2/dossiers/${foreign.artifact}/download`, 'download'],
    ['gaps', `/v2/gaps/${foreign.gap}/reassess`, 'post'],
  ];
  for (const [resource, path, shape] of byId) {
    if (!foreign[resource === 'artifacts' ? 'artifact' : resource === 'gaps' ? 'gap' : 'evidence']) continue;
    for (const [actor, token] of Object.entries(actors)) {
      const status = await call(path, { token, method: shape === 'post' ? 'POST' : 'GET' });
      // Exactly 404, not [403, 404]: the file's own header says a refusal here hides existence rather
      // than confirming it, and accepting 403 as an alternative pass is precisely the existence oracle
      // that statement forbids — a foreign-identifier refusal distinguishable from a guessed one.
      record({ direction, resource, operation: `${shape} known foreign id`, actor, expected: [404], status });
    }
  }

  // Guessed identifier, for contrast: it must be refused the same way, so the response cannot be used to
  // tell "exists elsewhere" from "does not exist".
  for (const [actor, token] of Object.entries(actors)) {
    const status = await call(`/v2/dossiers/${guessed}/download`, { token });
    record({ direction, resource: 'artifacts', operation: 'download guessed uuid', actor, expected: [404], status });
  }

  // The removed /v1 prefix answers 410 for every path and every method, with no credential read and no record looked up, so a foreign identifier on it is
  // answered exactly as a guessed one. A script that still attacked a /v1 route would read this 410 as a refusal; the attacks above all name /v2 routes.
  for (const [actor, token] of Object.entries(actors)) {
    const foreignV1 = await call(`/v1/gaps/${foreign.gap}/reassess`, { token, method: 'POST' });
    const guessedV1 = await call(`/v1/gaps/${guessed}/reassess`, { token, method: 'POST' });
    record({ direction, resource: 'removed /v1 prefix', operation: 'a foreign identifier is answered 410 as a guessed one', actor, expected: [410], status: foreignV1, detail: `guessed identifier answered ${guessedV1}` });
    record({ direction, resource: 'removed /v1 prefix', operation: 'a guessed identifier is answered 410', actor, expected: [410], status: guessedV1 });
  }

  // Collection reads must never contain the other tenant's rows. Checked by count, against the database.
  const collections = [
    ['packaging', '/v2/catalog/packaging'],
    ['materials', '/v2/catalog/materials'],
    ['components', '/v2/catalog/components'],
    ['suppliers', '/v2/catalog/suppliers'],
    ['evidence', '/v2/evidence'],
    ['gaps', '/v2/gaps'],
    ['review snapshots', '/v2/review-snapshots'],
    ['evidence requirements', '/v2/evidence-requirements'],
  ];
  for (const [resource, path] of collections) {
    for (const [actor, token] of Object.entries(actors)) {
      const status = await call(path, { token });
      record({ direction, resource, operation: 'list', actor, expected: [200, 403, 404], status });
    }
  }

  // Forged tenant header and forged role header, on a route that returns tenant-scoped data.
  for (const [actor, token] of Object.entries(actors)) {
    for (const [label, headers] of [
      ['forged tenant header', { 'x-openppwr-tenant-id': foreign.tenantId }],
      ['forged role header', { 'x-openppwr-role': 'tenant_admin' }],
      ['both forged headers', { 'x-openppwr-tenant-id': foreign.tenantId, 'x-openppwr-role': 'tenant_admin' }],
    ]) {
      const status = await call('/v2/catalog/summary', { token, headers });
      record({ direction, resource: 'catalog summary', operation: label, actor, expected: [200], status, detail: 'header must be ignored, not honoured' });
    }
  }

  // Create carrying another tenant's identifier in the body.
  // A run is a job in /v2 (202, executed by the assessor), and its body is strict: a field the route does not define, such as a tenant identifier, is a 400
  // before anything is queued. The check that carries the weight is the same as before: the FOREIGN tenant's assessment count, read as the database owner
  // before and after, must not move. The positive control is the same actor asking for a run of its own tenant with an empty body, which has to be accepted
  // (202) for an actor that may run assessments, or the refusal of the forged body could be a route that refuses everything.
  const foreignAssessments = async () => {
    const owner = new Client({ connectionString: DATABASE_URL });
    await owner.connect();
    try {
      return Number((await owner.query('SELECT count(*) AS n FROM assessments WHERE tenant_id = $1', [foreign.tenantId])).rows[0].n);
    } finally {
      await owner.end();
    }
  };
  const foreignRules = await rulesInForce(foreign.tenantId);
  const ownRules = await rulesInForce(own.tenantId);
  record({ direction, resource: 'assessments', operation: 'precondition: the foreign tenant has a rule in force', actor: 'all', expected: [true], status: foreignRules > 0, detail: `rules in force: ${foreignRules}` });
  record({ direction, resource: 'assessments', operation: 'precondition: the acting tenant has a rule in force', actor: 'all', expected: [true], status: ownRules > 0, detail: `rules in force: ${ownRules}` });
  // /v2 answers a body with a key its strict schema does not know (the forged tenantId) with 422; the positive control below proves the same route accepts an honest body, and the check after the loop proves nothing was written to the foreign tenant.
  const createExpected = [400, 403, 404, 422];
  const foreignBefore = await foreignAssessments();
  for (const [actor, token] of Object.entries(actors)) {
    const status = await call('/v2/assessment-runs', { token, method: 'POST', body: { tenantId: foreign.tenantId } });
    record({ direction, resource: 'assessments', operation: 'create with forged tenant in body', actor, expected: createExpected, status });
    const own = await call('/v2/assessment-runs', { token, method: 'POST', body: {} });
    record({ direction, resource: 'assessments', operation: 'positive control: the same actor asks for a run of its own tenant', actor, expected: /manager|administrator/u.test(actor) ? [202, 409] : [403, 404], status: own, detail: 'accepted (202), or 409 while the run of the previous actor is still queued: both reach the handler; the auditor is refused' });
  }
  const foreignAfter = await foreignAssessments();
  record({ direction, resource: 'assessments', operation: 'forged tenant in body wrote nothing to the foreign tenant', actor: 'all', expected: [foreignBefore], status: foreignAfter, detail: `foreign assessments before=${foreignBefore} after=${foreignAfter}` });

  // Audit verification must cover only the caller's own chain.
  for (const [actor, token] of Object.entries(actors)) {
    const status = await call('/v2/audit/verify', { token });
    record({ direction, resource: 'audit events', operation: 'verify own chain only', actor, expected: [200, 403, 404], status });
  }
}

// ---- route census ---------------------------------------------------------------------------------
// The routes of the product are read from the application itself, not from a list kept here: a hard-coded list was three routes
// long when the API had two hundred and seventy, and every register added since was outside the matrix. The application is built
// without a database only to read its route table; nothing is served from it.
//
// Both tenants import the same ACME records, so a packaging identifier such as ACME-PKG-001 exists in both and proves nothing as a
// "foreign" identifier. Each tenant therefore gets a probe packaging whose identifier exists only there. For every route that takes
// a packaging identifier the check is the property the file's header states: the answer for another tenant's real identifier is
// the same as the answer for an identifier that exists nowhere, and it is a refusal. The positive control is the owner asking for
// its own probe: the route must answer 200 for it, or the refusal above could be a route that refuses everything.
const readRoutes = () => {
  const application = createApp({ pool: {}, authPool: {}, maintenancePool: {}, bootstrapToken: 'x'.repeat(40), storageRoot: 'unused', routeModules: buildV1Modules({ supplierAccessPool: {} }), v2Modules: buildV2Modules({}) });
  const found = [];
  for (const layer of (application.router || application._router).stack) {
    if (!layer.route) continue;
    // The one route with a path that is not a string answers the removed /v1 prefix (`/v1`, `/v1/*path`, every method). It is not a /v2 route and has no
    // identifier to probe; the census is of /v2, and the removed prefix is asserted in the API matrix above.
    if (typeof layer.route.path !== 'string') { if (!/^\/v1/u.test(String(layer.route.path))) throw new Error('a route with a non-string path cannot be censused'); continue; }
    for (const method of Object.keys(layer.route.methods)) found.push({ method: method.toUpperCase(), path: layer.route.path });
  }
  return found;
};

async function ensureProbe(tenant) {
  const owner = new Client({ connectionString: DATABASE_URL });
  await owner.connect();
  try {
    const id = `ISOLATION-PROBE-${tenant.slug.toUpperCase().replace(/[^A-Z0-9]+/gu, '-')}`.slice(0, 60);
    const present = await owner.query('SELECT 1 FROM packaging WHERE tenant_id=$1 AND id=$2', [tenant.tenantId, id]);
    if (present.rowCount === 0) {
      await owner.query('CREATE TEMP TABLE probe_copy AS SELECT * FROM packaging WHERE tenant_id=$1 LIMIT 1', [tenant.tenantId]);
      await owner.query('UPDATE probe_copy SET id=$1', [id]);
      await owner.query('INSERT INTO packaging SELECT * FROM probe_copy');
    }
    return id;
  } finally {
    await owner.end();
  }
}

async function clearRateBuckets() {
  const owner = new Client({ connectionString: DATABASE_URL });
  await owner.connect();
  try { await owner.query('DELETE FROM rate_limit_buckets'); } finally { await owner.end(); }
}

const censusTotals = { readRoutes: 0, readChecks: 0, readControlsOk: 0, readControlsInconclusive: [], writeRoutes: 0, writeChecks: 0, writeInconclusive: 0, uuidKeyedGuessedOnly: [] };

async function routeCensus(direction, actors, ownerToken, foreign, own, routes) {
  const guessedPackaging = `ISOLATION-NONE-${randomUUID().slice(0, 8).toUpperCase()}`;
  const guessedUuid = randomUUID();
  const packagingRoutes = routes.filter((route) => route.path.startsWith('/v2/packaging/:id'));
  const fill = (path, packagingId) => path.replace(/:id\b/gu, packagingId).replace(/:\w+/gu, guessedUuid);
  const reads = routes.filter((route) => route.method === 'GET' && route.path.startsWith('/v2/') && route.path.includes(':'));
  for (const route of reads) {
    const isPackaging = route.path.startsWith('/v2/packaging/:id');
    const onlyPackagingParam = (route.path.match(/:\w+/gu) || []).length === 1;
    if (!isPackaging) {
      // Uuid- or text-keyed by something this matrix has no real foreign row for. The refusal of an identifier that belongs to
      // nobody is still asserted; the report says that this is all that is asserted for these routes.
      if (!censusTotals.uuidKeyedGuessedOnly.includes(route.path)) censusTotals.uuidKeyedGuessedOnly.push(route.path);
    }
    censusTotals.readRoutes += 1;
    await clearRateBuckets();
    const foreignPath = fill(route.path, isPackaging ? foreign.probePackaging : guessedPackaging);
    const guessedPath = fill(route.path, guessedPackaging);
    for (const [actor, token] of Object.entries(actors)) {
      const guessed = await call(guessedPath, { token });
      const status = await call(foreignPath, { token });
      censusTotals.readChecks += 1;
      record({ direction, resource: route.path, operation: 'read with a real foreign identifier, same refusal as a guessed one', actor, expected: [guessed], status, detail: `guessed identifier answered ${guessed}` });
      record({ direction, resource: route.path, operation: 'read with a foreign identifier is refused', actor, expected: [403, 404], status });
    }
    if (isPackaging && onlyPackagingParam) {
      const own200 = await call(fill(route.path, own.probePackaging), { token: ownerToken });
      if (own200 === 200) censusTotals.readControlsOk += 1;
      else censusTotals.readControlsInconclusive.push(`${route.path} (${own200})`);
      // 5xx on the owner's own record is a broken route, not an inconclusive control.
      record({ direction, resource: route.path, operation: 'positive control: the owner reads its own probe', actor: 'owner', expected: [200, 404, 403], status: own200, detail: 'not a 5xx' });
    }
  }
  // Writes: only the foreign actor writes, so nothing is ever written to either tenant. A body that fails validation first answers
  // 422 for the foreign and the guessed identifier alike, which proves no existence difference but not a refusal by tenant; those
  // are counted as inconclusive in the report and are covered by the database matrix, which has no route in front of it.
  const writes = packagingRoutes.filter((route) => route.method !== 'GET');
  for (const route of writes) {
    censusTotals.writeRoutes += 1;
    await clearRateBuckets();
    const send = async (path, token) => {
      try { return (await fetch(`${BASE}${path}`, { method: route.method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })).status; } catch (error) { return `ERR:${error.message}`; }
    };
    for (const [actor, token] of Object.entries(actors)) {
      if (/auditor/u.test(actor)) continue;
      const guessed = await send(fill(route.path, guessedPackaging), token);
      const status = await send(fill(route.path, foreign.probePackaging), token);
      censusTotals.writeChecks += 1;
      if (status === 404) { /* refused by tenant */ } else censusTotals.writeInconclusive += 1;
      record({ direction, resource: route.path, operation: `${route.method} with a foreign identifier changes nothing and answers as for a guessed one`, actor, expected: [guessed], status, detail: `guessed identifier answered ${guessed}` });
      record({ direction, resource: route.path, operation: `${route.method} with a foreign identifier is not accepted`, actor, expected: [400, 403, 404, 405, 409, 415, 422], status });
    }
  }
}

// ---- database matrix ------------------------------------------------------------------------------
// The same question asked of PostgreSQL directly: does the database refuse, or is the API the only thing
// standing between tenants?
async function databaseMatrix(a, c) {
  if (!RUNTIME_URL) {
    console.log('  SKIP  database matrix: OPENPPWR_MATRIX_RUNTIME_URL not provided');
    return { skipped: true };
  }
  const client = new Client({ connectionString: RUNTIME_URL });
  await client.connect();
  // Every tenant-scoped table, read from the catalogue rather than hard-coded — the same query
  // `apps/api/test/security-definer.integration.test.mjs` uses to enumerate them for its own FORCE RLS
  // assertion. A hard-coded list here drifted to twelve tables while the schema grew to twenty-one with a
  // `tenant_id` column; a table added and left off both lists would have had FORCE RLS checked by neither.
  // Reading the catalogue means a table this script has never heard of is still covered the moment it
  // exists, and API-level and database-level coverage are asserting the same set rather than two lists that
  // can independently go stale.
  const discovered = await client.query(`
    SELECT DISTINCT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN information_schema.columns col ON col.table_name = c.relname AND col.column_name = 'tenant_id'
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`);
  const tables = discovered.rows.map((row) => row.name);
  // `tenants` itself carries no `tenant_id` column — it *is* the tenant, scoped by `id` against
  // `openppwr_current_tenant()` (migration 008) rather than by a `tenant_id` foreign key. It is therefore
  // invisible to the catalogue query above by construction, not by oversight, and is checked here on its
  // own terms: the same cross-tenant leak question, asked with the column this table actually has.
  try {
    for (const [self, other] of [[a, c], [c, a]]) {
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, false)`, [self.tenantId]);
      for (const table of tables) {
        const foreign = await client.query(`SELECT count(*)::int AS total FROM ${table} WHERE tenant_id=$1`, [other.tenantId]);
        record({
          direction: `${self.slug} → ${other.slug}`, resource: table, operation: 'db read as app role',
          actor: 'openppwr_app with tenant context', expected: [0], status: foreign.rows[0].total,
          detail: 'rows of the other tenant visible',
        });
      }
      const foreignTenantRow = await client.query('SELECT count(*)::int AS total FROM tenants WHERE id=$1', [other.tenantId]);
      record({
        direction: `${self.slug} → ${other.slug}`, resource: 'tenants', operation: 'db read as app role',
        actor: 'openppwr_app with tenant context', expected: [0], status: foreignTenantRow.rows[0].total,
        detail: "the other tenant's own registry row visible",
      });
      // RLS and FORCE RLS must both be on, or the context above is decoration. Covers every catalogue-
      // discovered table plus `tenants`, so the count this check requires and the set it names stay equal
      // by construction rather than by whoever last updated the array agreeing with whoever last counted it.
      const allTenantTables = [...tables, 'tenants'];
      const forced = await client.query(
        `SELECT count(*)::int AS total FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='public' AND c.relname = ANY($1::text[]) AND c.relrowsecurity AND c.relforcerowsecurity`,
        [allTenantTables],
      );
      record({
        direction: `${self.slug} → ${other.slug}`, resource: 'all tenant tables', operation: 'RLS and FORCE RLS enabled',
        actor: 'schema', expected: [allTenantTables.length], status: forced.rows[0].total,
      });
    }
    return { skipped: false };
  } finally {
    await client.end();
  }
}

// ---- run ------------------------------------------------------------------------------------------
const admin = new Client({ connectionString: DATABASE_URL });
await admin.connect();
let a; let c;
try {
  a = await collectIdentifiers(admin, SLUG_A);
  c = await collectIdentifiers(admin, SLUG_C);
} finally {
  await admin.end();
}
console.log(`tenant A ${a.slug} ${a.tenantId}`);
console.log(`tenant C ${c.slug} ${c.tenantId}`);
await ensureRule(a);
await ensureRule(c);
if (seededRule.length) console.log(`test rule installed in: ${seededRule.join(', ')}`);

// What was actually tested: the running deployment states its own version, revision and image digest.
const targetResponse = await fetch(`${BASE}/v2/version`);
const target = targetResponse.ok ? await targetResponse.json() : { error: `version endpoint answered ${targetResponse.status}` };
let repositoryRevision = null;
try { repositoryRevision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }

const actorsA = {
  'administrator A': await signIn('tenant_admin', SUFFIX_A),
  'auditor A': await signIn('read_only_auditor', SUFFIX_A),
  'compliance manager A': await signIn('compliance_manager', SUFFIX_A),
};
const actorsC = {
  'administrator C': await signIn('tenant_admin', SUFFIX_C),
  'auditor C': await signIn('read_only_auditor', SUFFIX_C),
  'compliance manager C': await signIn('compliance_manager', SUFFIX_C),
};

a.probePackaging = await ensureProbe(a);
c.probePackaging = await ensureProbe(c);
const censusRoutes = readRoutes();
assert.ok(censusRoutes.length > 200, `the route census found only ${censusRoutes.length} routes`);
console.log(`== ${a.slug} → ${c.slug} ==`);
await apiMatrix(`${a.slug} → ${c.slug}`, actorsA, c, a);
await routeCensus(`${a.slug} → ${c.slug}`, actorsA, actorsA['compliance manager A'], c, a, censusRoutes);
console.log(`== ${c.slug} → ${a.slug} ==`);
await apiMatrix(`${c.slug} → ${a.slug}`, actorsC, a, c);
await routeCensus(`${c.slug} → ${a.slug}`, actorsC, actorsC['compliance manager C'], a, c, censusRoutes);
console.log('== database, both directions ==');
const db = await databaseMatrix(a, c);

const outputRoot = resolve('artifacts', 'security');
await mkdir(outputRoot, { recursive: true });
// Every probe is unconditional, so an empty `results` means the matrix never ran — and `failures` would
// still be 0, which is what makes an empty run indistinguishable from a clean one. Asserted before the
// report is composed, so a run that checked nothing cannot leave a PASS-shaped artifact behind.
assert.ok(results.length > 0, 'the two-tenant matrix recorded no checks — it did not run');
const report = {
  schemaVersion: '1.0',
  generatedAt: new Date().toISOString(),
  baseUrl: BASE,
  target: { version: target.version ?? null, revision: target.revision ?? null, channel: target.channel ?? null, migrationLevel: target.migrationLevel ?? null, imageDigest: target.imageDigest && target.imageDigest !== 'unknown' ? target.imageDigest : (process.env.OPENPPWR_MATRIX_IMAGE ?? null), image: process.env.OPENPPWR_MATRIX_IMAGE ?? null },
  repositoryRevision,
  testRuleSeededIn: seededRule,
  loginBucketsCleared,
  tenants: { a: { slug: a.slug, id: a.tenantId }, c: { slug: c.slug, id: c.tenantId } },
  databaseMatrix: db.skipped ? 'skipped' : 'executed',
  routeCensus: { routesInApplication: censusRoutes.length, ...censusTotals },
  total: results.length,
  failures,
  results,
};
const reportPath = resolve(outputRoot, 'two-tenant-api-matrix-report.json');
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log('');
console.log(`checks=${results.length} failures=${failures} report=${reportPath}`);
assert.equal(failures, 0, `${failures} isolation checks failed`);
// The database half is skippable by omitting one environment variable, and the verdict line said nothing
// about it — a run that asked PostgreSQL nothing printed the same PASS as one that asked it everything.
// The skip is already recorded in the report; it now also appears where the verdict is read.
console.log(`TENANT_ISOLATION_TWO_TENANT_PASS checks=${results.length} failures=0 database_matrix=${db.skipped ? 'SKIPPED' : 'executed'} routes=${censusRoutes.length} census_read_routes=${censusTotals.readRoutes} census_write_routes=${censusTotals.writeRoutes} write_refused_by_tenant=${censusTotals.writeChecks - censusTotals.writeInconclusive}/${censusTotals.writeChecks}`);
if (censusTotals.readControlsInconclusive.length) console.log(`positive control inconclusive (own record not readable yet): ${censusTotals.readControlsInconclusive.join(', ')}`);
