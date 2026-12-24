import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeCursor } from '../src/api-version.mjs';
import {
  ASSESSMENT_RUN_MESSAGES, MAX_SCOPE_PACKAGINGS, ROUTE_CONTRACT, createAssessmentRuns, freezeItem, parseCreateFreeze, parseCreateRun, parseResultsPage,
  readRunPage, registerAssessmentRunRoutes, runItem,
} from '../src/assessment-run-service.mjs';

const code = (operation) => { try { operation(); } catch (error) { return error.code; } return null; };
const UUID = '33333333-3333-4333-8333-333333333333';

test('a run request: kind defaults to full, a scope is sorted and unique, a selection needs a scope, a full run takes none', () => {
  assert.deepEqual(parseCreateRun(undefined), { kind: 'full', scope: {} });
  assert.deepEqual(parseCreateRun({ kind: 'incremental' }), { kind: 'incremental', scope: {} });
  assert.deepEqual(parseCreateRun({ kind: 'selection', packagingIds: ['P2', 'P1', 'P2'], ruleIds: ['R1'] }), { kind: 'selection', scope: { packagingIds: ['P1', 'P2'], ruleIds: ['R1'] } });
  assert.equal(code(() => parseCreateRun({ kind: 'selection' })), 'ASSESSMENT_RUN_SCOPE_REQUIRED');
  assert.equal(code(() => parseCreateRun({ kind: 'full', ruleIds: ['R1'] })), 'ASSESSMENT_RUN_FIELD_INVALID');
});

test('a run request refuses what it does not know (negative control: each of these is accepted by a looser reader)', () => {
  assert.equal(code(() => parseCreateRun({ kind: 'weekly' })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateRun({ kind: 'selection', packagingIds: [] })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateRun({ kind: 'selection', packagingIds: ['bad id with spaces'] })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateRun({ kind: 'selection', packagingIds: [1] })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateRun({ kind: 'selection', packagingIds: Array.from({ length: MAX_SCOPE_PACKAGINGS + 1 }, (_, i) => `P${i}`) })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateRun({ tenantId: 'x' })), 'ASSESSMENT_RUN_FIELD_UNKNOWN');
  assert.equal(code(() => parseCreateRun([])), 'REQUEST_BODY_INVALID');
});

test('a freeze request takes a locale of the three languages only', () => {
  assert.deepEqual(parseCreateFreeze({}), { locale: 'en' });
  assert.deepEqual(parseCreateFreeze({ locale: 'de' }), { locale: 'de' });
  assert.equal(code(() => parseCreateFreeze({ locale: 'fr' })), 'ASSESSMENT_RUN_FIELD_INVALID');
  assert.equal(code(() => parseCreateFreeze({ extra: 1 })), 'ASSESSMENT_RUN_FIELD_UNKNOWN');
});

test('cursors carry exactly the position the module wrote; a foreign shape is refused', () => {
  assert.deepEqual(readRunPage({}), { limit: 100, after: null });
  assert.deepEqual(readRunPage({ cursor: encodeCursor({ t: '2027-01-01T00:00:00.000Z', i: UUID }) }).after, { requestedAt: '2027-01-01T00:00:00.000Z', id: UUID });
  assert.equal(code(() => readRunPage({ cursor: encodeCursor({ t: 'x', i: UUID }) })), 'CURSOR_INVALID');
  assert.equal(code(() => readRunPage({ cursor: encodeCursor({ i: UUID }) })), 'CURSOR_INVALID');
  assert.deepEqual(parseResultsPage({ cursor: encodeCursor({ i: UUID }) }), { limit: 100, after: UUID });
  assert.equal(code(() => parseResultsPage({ cursor: encodeCursor({ i: 'nope' }) })), 'CURSOR_INVALID');
  assert.equal(code(() => parseResultsPage({ limit: '501' })), 'PAGINATION_INVALID');
});

test('rows become answers without the internals', () => {
  const item = runItem({ id: UUID, kind: 'full', status: 'running', requested_at: '2027-01-01T00:00:00Z', started_at: null, finished_at: null, basis_at: '2027-01-01T00:00:00Z', scope: {}, total_pairs: 10, done_pairs: 4, outcome_counts: { PASS: 4 }, attempts: 1, cancel_requested: false, last_error_code: null, heartbeat_at: 'x', requested_by: 'y' });
  assert.deepEqual(Object.keys(item).sort(), ['attempts', 'basisAt', 'cancelRequested', 'donePairs', 'finishedAt', 'id', 'kind', 'lastErrorCode', 'outcomeCounts', 'requestedAt', 'scope', 'startedAt', 'status', 'totalPairs', 'verification']);
  // the verification state of the run: counted, with the code of a failed verification, and none of the verifier's own columns
  assert.deepEqual(item.verification, { verifiedChunks: 0, rejectedChunks: 0, errorCode: null, stalePairs: 0, staleSubjects: [] });
  const failed = runItem({ id: UUID, kind: 'full', status: 'failed', requested_at: '2027-01-01T00:00:00Z', started_at: null, finished_at: null, basis_at: '2027-01-01T00:00:00Z', scope: {}, total_pairs: 10, done_pairs: 4, outcome_counts: {}, attempts: 1, cancel_requested: false, last_error_code: 'VERIFICATION_MISMATCH', verified_chunks: 2, rejected_chunks: 1, verification_error_code: 'VERIFICATION_MISMATCH', verification_counts: { stalePairs: 3 } });
  assert.deepEqual(failed.verification, { verifiedChunks: 2, rejectedChunks: 1, errorCode: 'VERIFICATION_MISMATCH', stalePairs: 3, staleSubjects: [] });
  const frozen = freezeItem({ id: UUID, status: 'refused', requested_at: '2027-01-01T00:00:00Z', request: { locale: 'pl' }, attempts: 1, snapshot_id: null, refusal_code: 'READY_FOR_REVIEW_BLOCKED', refusal_details: { message: 'm' } });
  assert.deepEqual(frozen.refusal, { code: 'READY_FOR_REVIEW_BLOCKED', message: 'm', readinessJson: null });
  assert.equal(freezeItem({ id: UUID, status: 'refused', requested_at: '2027-01-01T00:00:00Z', request: {}, attempts: 1, refusal_code: 'X', refusal_details: { message: 'm', readiness: { openGaps: { count: 2 } } } }).refusal.readinessJson, '{"openGaps":{"count":2}}');
  assert.equal(frozen.locale, 'pl');
});

test('the contract: seven routes, permissions and rate classes as the synchronous routes use them', () => {
  const by = Object.fromEntries(ROUTE_CONTRACT.map((entry) => [`${entry.method} ${entry.path}`, entry]));
  assert.equal(ROUTE_CONTRACT.length, 7);
  assert.equal(by['post /v2/assessment-runs'].permission, 'assessment:run');
  assert.equal(by['post /v2/assessment-runs'].limitClass, 'assessmentRun');
  assert.equal(by['post /v2/assessment-runs'].response.status, 202);
  assert.equal(by['post /v2/review-freeze-runs'].permission, 'review:freeze');
  assert.equal(by['post /v2/review-freeze-runs'].limitClass, 'reviewFreeze');
  assert.equal(by['get /v2/assessment-runs/:id/results'].permission, 'read');
});

test('messages exist in three languages for every code the module raises', () => {
  const source = (await_import_text());
  const raised = new Set([...source.matchAll(/'((?:ASSESSMENT_RUN|REVIEW_FREEZE_RUN)_[A-Z_]+)'/gu)].map((match) => match[1]));
  for (const locale of ['en', 'pl', 'de']) for (const name of raised) assert.ok(ASSESSMENT_RUN_MESSAGES[locale][name], `${locale} lacks ${name}`);
  assert.deepEqual(Object.keys(ASSESSMENT_RUN_MESSAGES.pl).sort(), Object.keys(ASSESSMENT_RUN_MESSAGES.en).sort());
  assert.deepEqual(Object.keys(ASSESSMENT_RUN_MESSAGES.de).sort(), Object.keys(ASSESSMENT_RUN_MESSAGES.en).sort());
});

function await_import_text() {
  // eslint-disable-next-line no-undef
  return globalThis.process.getBuiltinModule('node:fs').readFileSync(new URL('../src/assessment-run-service.mjs', import.meta.url), 'utf8');
}

// ---- the operations and the routes, against a recording database -------------------------------------------

function recordingTransaction(answers) {
  const log = [];
  const withTenantTransaction = async (pool, identity, operation) => operation({
    async query(sql, params) {
      const text = String(sql).replace(/\s+/gu, ' ').trim();
      log.push({ text, params });
      for (const [pattern, answer] of answers) if (pattern.test(text)) return typeof answer === 'function' ? answer(params) : answer;
      return { rows: [], rowCount: 0 };
    },
    openppwrActorCredential: null,
  });
  return { withTenantTransaction, log };
}
const identity = { tenantId: '11111111-1111-4111-8111-111111111111', actorId: '22222222-2222-4222-8222-222222222222', role: 'compliance_manager' };
const runRow = { id: UUID, kind: 'full', status: 'queued', requested_at: '2027-01-01T00:00:00Z', started_at: null, finished_at: null, basis_at: '2027-01-01T00:00:00Z', scope: {}, total_pairs: null, done_pairs: 0, outcome_counts: {}, attempts: 0, cancel_requested: false, last_error_code: null };

// One rule version in force, as the table holds it: the request asks for the rules in force before it writes a job.
const ruleRow = { rule_id: 'R-1', version: '1.0.0', lifecycle_status: 'approved', effective_from: new Date('2020-01-01'), effective_to: null, publication_date: new Date('2020-01-01'), precedence: 0, source_reference: 'x', reviewer_status: 'n/a', required_inputs: [], required_evidence: [], applicability: {}, checks: [], subject_kind: 'packaging' };
const RULES_IN_FORCE = [/^SELECT \* FROM rule_versions/u, { rows: [ruleRow], rowCount: 1 }];

test('a second request while one is active is a 409 that names the job in the way (the unique index answers, the service reports)', async () => {
  let first = true;
  const { withTenantTransaction } = recordingTransaction([
    RULES_IN_FORCE,
    [/^INSERT INTO assessment_runs/u, () => { throw Object.assign(new Error('duplicate'), { code: '23505', constraint: 'assessment_runs_one_active_per_tenant' }); }],
    [/^SELECT id FROM assessment_runs WHERE status IN/u, { rows: [{ id: UUID }], rowCount: 1 }],
  ]);
  const operations = createAssessmentRuns({ pool: {}, withTenantTransaction });
  await assert.rejects(operations.create(identity, {}), (error) => error.code === 'ASSESSMENT_RUN_ACTIVE' && error.status === 409 && error.activeId === UUID);
  // Negative control: another unique violation is not mistaken for it.
  const other = createAssessmentRuns({ pool: {}, withTenantTransaction: async () => { throw Object.assign(new Error('x'), { code: '23505', constraint: 'something_else' }); } });
  await assert.rejects(other.create(identity, {}), (error) => error.code === '23505');
  assert.equal(first, true);
});

test('a request writes the job and its audit event in one transaction, with the requester and no result data', async () => {
  const { withTenantTransaction, log } = recordingTransaction([
    RULES_IN_FORCE,
    [/^INSERT INTO assessment_runs/u, { rows: [runRow], rowCount: 1 }],
    [/append_openppwr_audit_event/u, { rows: [{ event_id: 'e', event_hash: 'h', previous_hash: 'p' }], rowCount: 1 }],
  ]);
  const result = await createAssessmentRuns({ pool: {}, withTenantTransaction }).create(identity, { kind: 'incremental' });
  assert.equal(result.status, 'queued');
  assert.deepEqual(log.map((entry) => entry.text.split(' ')[0]), ['SELECT', 'INSERT', 'SELECT']);
  assert.equal(log[1].params[3], identity.actorId);
  assert.equal(log[2].params[1], 'assessment_run.requested');
});

test('a request with no rule in force is refused before any job is written (1.4.0 said NO_RULES_IN_FORCE; a job over no rule would end succeeded with zero pairs)', async () => {
  const { withTenantTransaction, log } = recordingTransaction([
    [/^INSERT INTO assessment_runs/u, { rows: [runRow], rowCount: 1 }],
  ]);
  const operations = createAssessmentRuns({ pool: {}, withTenantTransaction });
  await assert.rejects(operations.create(identity, { kind: 'full' }), (error) => error.code === 'NO_RULES_IN_FORCE' && error.status === 422);
  assert.equal(log.some((entry) => /^INSERT/u.test(entry.text)), false, 'no job, no audit event');
  // Negative control: with a rule in force the same request is accepted.
  const accepting = recordingTransaction([RULES_IN_FORCE, [/^INSERT INTO assessment_runs/u, { rows: [runRow], rowCount: 1 }], [/append_openppwr_audit_event/u, { rows: [{ event_id: 'e', event_hash: 'h', previous_hash: 'p' }], rowCount: 1 }]]);
  assert.equal((await createAssessmentRuns({ pool: {}, withTenantTransaction: accepting.withTenantTransaction }).create(identity, { kind: 'full' })).status, 'queued');
});

test('cancel: a queued run is cancelled at once, a running one is flagged, an ended one is a 409, an unknown one a 404', async () => {
  const cases = [['queued', /UPDATE assessment_runs SET status = 'cancelled'/u], ['running', /UPDATE assessment_runs SET cancel_requested = true/u]];
  for (const [status, pattern] of cases) {
    const { withTenantTransaction, log } = recordingTransaction([
      [/FOR NO KEY UPDATE/u, { rows: [{ status }], rowCount: 1 }],
      [/^SELECT id, kind/u, { rows: [{ ...runRow, status }], rowCount: 1 }],
      [/append_openppwr_audit_event/u, { rows: [{ event_id: 'e', event_hash: 'h', previous_hash: 'p' }], rowCount: 1 }],
    ]);
    await createAssessmentRuns({ pool: {}, withTenantTransaction }).cancel(identity, UUID);
    assert.ok(log.some((entry) => pattern.test(entry.text)), status);
  }
  const ended = recordingTransaction([[/FOR NO KEY UPDATE/u, { rows: [{ status: 'succeeded' }], rowCount: 1 }]]);
  await assert.rejects(createAssessmentRuns({ pool: {}, withTenantTransaction: ended.withTenantTransaction }).cancel(identity, UUID), (error) => error.status === 409);
  const missing = recordingTransaction([]);
  await assert.rejects(createAssessmentRuns({ pool: {}, withTenantTransaction: missing.withTenantTransaction }).cancel(identity, UUID), (error) => error.status === 404);
});

test('routes: seven are registered, a supplier is answered 404 before the permission check, and each route checks its permission', async () => {
  const routes = new Map();
  const app = { get: (path, ...handlers) => routes.set(`get ${path}`, handlers), post: (path, ...handlers) => routes.set(`post ${path}`, handlers) };
  const checked = [];
  const deps = {
    express: { json: () => 'json' }, pool: {}, rateLimit: (name) => `limit:${name}`, asyncRoute: (handler) => handler,
    requirePermission: (who, permission) => checked.push(permission), requireUuid: (value) => value,
    withTenantTransaction: async (pool, who, operation) => operation({ query: async () => ({ rows: [runRow], rowCount: 1 }) }),
  };
  registerAssessmentRunRoutes(app, deps);
  assert.deepEqual([...routes.keys()].sort(), ROUTE_CONTRACT.map((entry) => `${entry.method} ${entry.path}`).sort());
  const handler = (key) => routes.get(key).at(-1);
  const response = { status() { return this; }, set() { return this; }, json(body) { this.body = body; return this; } };
  await assert.rejects(handler('get /v2/assessment-runs')({ identity: { ...identity, role: 'supplier_user' }, query: {} }, response), (error) => error.status === 404);
  assert.deepEqual(checked, [], 'the supplier never reached the permission check');
  await handler('get /v2/assessment-runs')({ identity, query: {} }, { ...response, json() { return this; } });
  await handler('post /v2/review-freeze-runs')({ identity, body: {} }, response).catch(() => {});
  assert.deepEqual(checked, ['read', 'review:freeze']);
  assert.equal(routes.get('post /v2/assessment-runs')[0], 'limit:assessmentRun');
  assert.equal(routes.get('post /v2/review-freeze-runs')[0], 'limit:reviewFreeze');
});
