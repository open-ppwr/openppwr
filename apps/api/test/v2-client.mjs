// A client of the real /v2 routes for the integration tests that used the removed /v1 routes. Not a test file.
//
// Every function calls the product's own routes. Nothing is written to the database on the side and no refusal is softened: a test that
// expects 422 or 404 gets exactly that status from the route. What the functions add is the work a v1 call did in one request and v2 does
// in several: a job is posted, the assessor of the test process executes it, the result is read. The shape of the return value is
// `{ status, response: { status }, body }`, the same as the local `jsonRequest` helpers of the old tests, so that old assertions on `body` keep working.
//
// Make a client with `makeClient({ baseUrl, tokenOf })`, or `clientOf(h)` for a harness of bulk-harness.mjs.

import { createPool } from '@openppwr/database';
import { acmeRowVersion2 } from '@openppwr/testing';
import { createRunServices } from './run-services.mjs';

const LEGAL_LEVELS = new Set(['sales', 'grouped', 'transport', 'ecommerce']);

// A catalogue document in the shape of version 1 (rows with packagingType, country, recycledContentPct) in the shape /v2 takes.
// An unknown packagingType is not repaired: it becomes an unknown packagingLevel, so the route still refuses it, with its own code.
export function catalogueV2(document) {
  // A document with decisions (`{ payload, decisions }`) carries the catalogue in `payload`.
  if (document !== null && typeof document === 'object' && document.payload && typeof document.payload === 'object') return { ...document, payload: catalogueV2(document.payload) };
  if (document === null || typeof document !== 'object' || !Array.isArray(document.packaging)) return document;
  return {
    ...document,
    packaging: document.packaging.map((row) => {
      if (row === null || typeof row !== 'object' || !Object.hasOwn(row, 'packagingType')) return row;
      const next = acmeRowVersion2(row);
      if (typeof row.packagingType === 'string' && row.packagingType !== 'reusable' && !LEGAL_LEVELS.has(row.packagingType)) next.packagingLevel = row.packagingType;
      return next;
    }),
  };
}

// The counts of a v2 import run under the names the v1 answer used (`totalRows`, `acceptedRows`, `rejectedRows`), derived from `rowCounts`; the run is not changed.
export function withRowAliases(run) {
  const counts = run?.rowCounts;
  return counts ? { ...run, totalRows: counts.checked, acceptedRows: counts.accepted, rejectedRows: counts.rejected } : run;
}

export function makeClient({ baseUrl, tokenOf, fetchImpl = fetch }) {
  const send = async (path, { method = 'GET', as = 'compliance_manager', token, body, headers = {}, raw = false } = {}) => {
    const isText = typeof body === 'string' || Buffer.isBuffer(body);
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token ?? tokenOf(as)}` }), ...(body !== undefined && !isText ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : (isText ? body : JSON.stringify(body)),
    });
    if (raw) return { status: response.status, response, headers: response.headers, text: await response.text() };
    const text = await response.text();
    let parsed = null;
    try { parsed = text === '' ? null : JSON.parse(text); } catch { parsed = text; }
    return { status: response.status, response: { status: response.status, headers: response.headers }, headers: response.headers, body: parsed };
  };
  return { baseUrl, tokenOf, send };
}

export const clientOf = (h) => makeClient({ baseUrl: h.baseUrl, tokenOf: (role) => h.identities[role].token });

// POST /v2/imports. `document` is a JSON document in the old shape (converted by catalogueV2) or, with `csv`, the text of a CSV file.
// 200: `body` is the import run. 422 with IMPORT_REJECTED or FIELD_REMOVED: the route answers with an error and names the run in
// `Location`; the run (its `errors` rows and `status: 'rejected'`) is read through GET /v2/imports/:id and put in `body.run`, the route's own
// error stays in `body.error`. Other refusals (404, 409, 415, 422 IMPORT_KIND_UNKNOWN) are returned as they came.
export async function importCatalog(c, document, { kind = 'master-data', mode = 'apply', as = 'packaging_editor', token, key, csv, lang, convert = true } = {}) {
  const isCsv = csv !== undefined;
  const headers = { 'content-type': isCsv ? 'text/csv' : 'application/json' };
  if (key !== undefined) headers['idempotency-key'] = key;
  if (lang) headers['accept-language'] = lang;
  const payload = isCsv ? csv : JSON.stringify(convert ? catalogueV2(document) : document);
  const answer = await c.send(`/v2/imports?kind=${encodeURIComponent(kind)}&mode=${mode}`, { method: 'POST', as, token, body: payload, headers });
  const location = answer.headers.get('location');
  if (answer.status === 422 && location) {
    const run = await c.send(location, { as, token, headers: lang ? { 'accept-language': lang } : {} });
    // A refusal before any row was recorded (a decision is missing, for one) names a run that does not exist: the route's answer stands.
    if (run.status !== 200) return answer;
    return { ...answer, body: withRowAliases({ ...(run.body ?? {}), run: run.body, error: answer.body?.error }) };
  }
  return answer.status === 200 ? { ...answer, body: withRowAliases(answer.body) } : answer;
}

export const importRegister = (c, register, csv, options = {}) => importCatalog(c, null, { ...options, kind: `register:${register}`, mode: options.dryRun ? 'validate' : 'apply', csv, as: options.as ?? 'compliance_manager' });
export const importMasterDataCsv = (c, csv, options = {}) => importCatalog(c, null, { ...options, kind: 'master-data', csv });
export const exportKind = (c, kind, { format, query = '', as = 'compliance_manager', token, raw = false, headers } = {}) => c.send(`/v2/exports/${kind}${format ? `?format=${format}${query}` : (query ? `?${query.replace(/^&/u, '')}` : '')}`, { as, token, raw, headers });

async function driveUntil(assessor, poll, { limit = 400 } = {}) {
  for (let pass = 0; pass < limit; pass += 1) {
    const state = await poll();
    if (!['queued', 'running', 'verifying'].includes(state.body?.status)) return state;
    await assessor.tick();
  }
  throw new Error('the assessor did not finish the job within the bound');
}

// The assessor service of the test process: the principal `openppwr_assessor` of the test database (`database.assessorUrl`) and the service's own
// code, the way the product runs it, with a tick the test drives. `stop()` ends its pool.
export function startTestAssessor(database, options = {}) {
  const pool = createPool(database.assessorUrl);
  const verifierPool = createPool(database.verifierUrl);
  const assessor = createRunServices({ assessorPool: pool, verifierPool, ...options });
  return { tick: (...args) => assessor.tick(...args), stop: async () => { await pool.end(); await verifierPool.end(); }, service: assessor };
}

// The outcomes of the results of a run, counted: the figure the answer of the v1 run carried at its top (`outcomes`).
export const outcomesOf = (results) => results.reduce((counts, item) => ({ ...counts, [item.outcome]: (counts[item.outcome] ?? 0) + 1 }), { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 });

// The job `accepted` (the 202 answer of a route that starts an assessment run) is executed by the assessor and its results are read over every
// page. `status` is 201 when the job succeeded (what the v1 run answered), 409 otherwise; `accepted` is the 202 answer, `run` the finished job;
// `body.results` are the results of the job, `body.outcomes` their count per outcome, `body.run` the job.
export async function finishRun(c, assessor, accepted, { as = 'compliance_manager', token } = {}) {
  const done = await driveUntil(assessor, () => c.send(`/v2/assessment-runs/${accepted.body.id}`, { as, token }));
  const results = [];
  let cursor = null;
  do {
    const page = await c.send(`/v2/assessment-runs/${accepted.body.id}/results?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { as, token });
    if (page.status !== 200) return page;
    results.push(...page.body.items);
    cursor = page.body.nextCursor ?? null;
  } while (cursor);
  const status = done.body.status === 'succeeded' ? 201 : 409;
  return { status, response: { status }, accepted, run: done.body, body: { results, outcomes: outcomesOf(results), run: done.body } };
}

// POST /v2/assessment-runs (default body {kind:'full'}), then finishRun. Not accepted (not 202): the route's answer, unchanged.
export async function runAssessment(c, assessor, body = { kind: 'full' }, { as = 'compliance_manager', token } = {}) {
  const accepted = await c.send('/v2/assessment-runs', { method: 'POST', as, token, body });
  return accepted.status === 202 ? finishRun(c, assessor, accepted, { as, token }) : accepted;
}

// POST /v2/gaps/:id/reassess (the run of the subject of the gap, 202), then finishRun. Not accepted: the route's answer, unchanged.
export async function reassessGap(c, assessor, gapId, { as = 'compliance_manager', token } = {}) {
  const accepted = await c.send(`/v2/gaps/${gapId}/reassess`, { method: 'POST', as, token });
  return accepted.status === 202 ? finishRun(c, assessor, accepted, { as, token }) : accepted;
}

const parsedOrNull = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };

// POST /v2/review-freeze-runs, the assessor executes it, the snapshot is read. Success: `status` 201 and `body` is the snapshot
// (GET /v2/review-snapshots/:id) with `id`. Refusal of the review: `status` 409, `body.error.code` is the refusal code of the job and
// `body.readinessJson` its readiness report, `run` is the job. Not accepted by the route: its own answer.
export async function freezeReview(c, assessor, { locale } = {}, { as = 'compliance_manager', token } = {}) {
  const accepted = await c.send('/v2/review-freeze-runs', { method: 'POST', as, token, body: locale ? { locale } : {} });
  if (accepted.status !== 202) return accepted;
  const done = await driveUntil(assessor, () => c.send(`/v2/review-freeze-runs/${accepted.body.id}`, { as, token }));
  if (done.body.status === 'refused') return { status: 409, response: { status: 409 }, accepted, run: done.body, body: { error: { code: done.body.refusal.code, message: done.body.refusal.message }, readinessJson: done.body.refusal.readinessJson, readiness: parsedOrNull(done.body.refusal.readinessJson) } };
  if (done.body.status !== 'succeeded') return { status: 500, response: { status: 500 }, accepted, run: done.body, body: { error: { code: done.body.lastErrorCode ?? done.body.status } } };
  const snapshot = await c.send(`/v2/review-snapshots/${done.body.snapshotId}`, { as, token });
  return { status: 201, response: { status: 201 }, accepted, run: done.body, body: { ...snapshot.body, id: done.body.snapshotId } };
}

// POST /v2/review-snapshots/:id/dossier, unchanged answer (201 with the artifacts).
export const generateDossier = (c, snapshotId, { as = 'compliance_manager', token, headers } = {}) => c.send(`/v2/review-snapshots/${snapshotId}/dossier`, { method: 'POST', as, token, headers });

// The demonstration rule of the 1.x tests (format 1) reads the legacy columns `packaging_type` and `recycled_content_pct`, which a v2 file
// no longer writes. This loads the ACME catalogue (or the given packaging rows, in the old shape) the way a database upgraded from 1.4.0
// carries it: the file is applied, the legacy columns are set from the old figures, and the file is applied again with every packaging renamed
// so that the evidence requirements follow the data (a change needs `decisions`, which need `compliance_manager`).
// `database.admin` writes the legacy columns; this is the only thing done on the side, and it is what the upgrade of 1.4.0 left in place.
export async function loadLegacyDemoCatalogue(c, database, { catalogue, key = 'legacy-demo-catalogue', fixtures } = {}) {
  const { createAcmeCatalog, createAcmeValidJsonImportUpgraded } = await import('@openppwr/testing');
  const document = catalogue ?? createAcmeValidJsonImportUpgraded();
  const first = await importCatalog(c, document, { key });
  if (first.status !== 200) return first;
  for (const row of fixtures ?? createAcmeCatalog().packaging) {
    await database.admin.query('UPDATE packaging SET recycled_content_pct = $1, packaging_type = $2 WHERE id = $3', [row.recycledContentPct ?? null, row.packagingType ?? null, row.id]);
  }
  const renamed = { ...document, packaging: document.packaging.map((row) => ({ ...row, name: `${row.name} (updated)` })) };
  return importCatalog(c, { payload: renamed, decisions: Object.fromEntries(renamed.packaging.map((row) => [row.id, { conformityMayBeAffected: false, reassessmentRequired: false }])) }, { key: `${key}-again`, as: 'compliance_manager' });
}
