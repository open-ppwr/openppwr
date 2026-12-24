// NOT RUN: written while the database was in use by another job. Supplier surveys (migrations 101 to 103,
// apps/api/src/survey-service.mjs): the lifecycle, rounds, the hash, the audit trail, the states the database refuses, and that an
// answer changes no assessment input.
//
// Needs from the stream that wires the API (not this stream, see the report): the permissions `survey:manage`, `survey:review` and
// `survey:answer` in `permissions.mjs`, and the module mounted. Until then the routes answer 403 or 404. The harness mounts the
// registration as a route module (the same dependencies as a /v2 module):
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/surveys.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/survey-service.mjs';
import { answersSha256 } from '../src/survey-validation.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
const staff = 'compliance_manager';
const sql = (text, values = []) => h.admin(text, values);

before(async () => {
  h = await startHarness('api-surveys');
  // The bootstrapped supplier account is tied to the supplier of the catalogue.
  await sql(`UPDATE identities SET supplier_id = 'SUP-1' WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId]);
});
after(async () => { await h?.stop(); });

const template = (code, extra = {}) => ({
  code, title: { en: `Survey ${code}` }, intro: {},
  questions: [
    { code: 'name', kind: 'text', required: true, label: { en: 'Name' } },
    { code: 'count', kind: 'number', required: true, label: { en: 'Count' }, constraints: { min: 0 } },
    { code: 'note', kind: 'text', required: false, label: { en: 'Note' } },
  ],
  ...extra,
});
async function publishedTemplate(code) {
  const created = await h.json('/v2/survey-templates', { method: 'POST', as: staff, body: template(code) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await assertMatchesContract(entry('post', '/v2/survey-templates'), created);
  const published = await h.json(`/v2/survey-templates/${created.body.id}/publish`, { method: 'POST', as: staff });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  return published.body;
}
async function sentRequest(code, { scopeKind = 'supplier', supplierId = 'SUP-1' } = {}) {
  const t = await publishedTemplate(code);
  const created = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: t.id, scopeKind, items: [{ supplierId }] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await assertMatchesContract(entry('post', '/v2/survey-requests'), created);
  const id = created.body.items[0].id;
  const sent = await h.json(`/v2/survey-requests/${id}/send`, { method: 'POST', as: staff });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  return { id, template: t };
}
const answer = (id, answers) => h.json(`/v2/my/survey-requests/${id}/answers`, { method: 'PUT', as: 'supplier_user', body: { answers } });
const submit = (id) => h.json(`/v2/my/survey-requests/${id}/submit`, { method: 'POST', as: 'supplier_user' });

test('1. lifecycle: draft, sent, partial save, refused incomplete submit, submit, return with reason, round two keeps the answers, accept', async () => {
  const { id } = await sentRequest('life-1');
  const saved = await answer(id, [{ questionCode: 'name', value: 'First answer' }]);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  await assertMatchesContract(entry('put', '/v2/my/survey-requests/:id/answers'), saved);
  assert.equal(saved.body.missingRequired, 1);
  const early = await submit(id);
  assert.equal(early.status, 422);
  assert.equal(early.body.error.code, 'SURVEY_ANSWERS_INCOMPLETE');
  assert.equal((await answer(id, [{ questionCode: 'count', value: 3 }])).status, 200);
  const done = await submit(id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'submitted');
  // the supplier cannot change a submitted round
  assert.equal((await answer(id, [{ questionCode: 'name', value: 'late' }])).status, 409);
  // return needs a reason
  assert.equal((await h.json(`/v2/survey-requests/${id}/return`, { method: 'POST', as: staff, body: { reason: '   ' } })).status, 422);
  const returned = await h.json(`/v2/survey-requests/${id}/return`, { method: 'POST', as: staff, body: { reason: 'Please check the count.' } });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual([returned.body.status, returned.body.round], ['in_progress', 2]);
  const detail = await h.json(`/v2/my/survey-requests/${id}`, { as: 'supplier_user' });
  await assertMatchesContract(entry('get', '/v2/my/survey-requests/:id'), detail);
  const round2 = detail.body.rounds.find((round) => round.round === 2);
  assert.equal(round2.answers.length, 2, 'the answers of round one are copied into round two');
  assert.equal(detail.body.rounds.find((round) => round.round === 1).returnReason, 'Please check the count.');
  assert.equal((await answer(id, [{ questionCode: 'count', value: 4 }])).status, 200);
  assert.equal((await submit(id)).status, 200);
  const accepted = await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as: staff });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.status, 'accepted');
  // closed: no step is possible any more
  assert.equal((await h.json(`/v2/survey-requests/${id}/cancel`, { method: 'POST', as: staff })).status, 409);
  assert.equal((await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as: staff })).status, 409);
});

test('2. the hash in the audit event, the export and the stored rows agree; the export of round one keeps the first answers', async () => {
  const { id } = await sentRequest('hash-1');
  await answer(id, [{ questionCode: 'name', value: 'A' }, { questionCode: 'count', value: 1 }]);
  await submit(id);
  const exported = await h.json(`/v2/survey-requests/${id}/export`, { as: staff });
  assert.equal(exported.status, 200);
  await assertMatchesContract(entry('get', '/v2/survey-requests/:id/export'), exported);
  const round = exported.body.rounds.find((item) => item.round === 1);
  assert.equal(round.answersHashMatches, true);
  assert.equal(round.answersSha256, answersSha256(round.answers));
  const audit = (await sql(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'survey_request.submitted' AND entity_id = $2`, [h.tenantId, id])).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].payload.answersSha256, round.answersSha256);
  // negative control: the hash is sensitive to a changed answer
  assert.notEqual(answersSha256(round.answers.map((item) => (item.questionCode === 'name' ? { ...item, value: 'changed' } : item))), round.answersSha256);
});

test('3. the audit trail carries identifiers and a hash, never a question, an answer, a reason or a note', async () => {
  const { id } = await sentRequest('audit-1');
  await answer(id, [{ questionCode: 'name', value: 'SECRET-ANSWER-TEXT' }, { questionCode: 'count', value: 2 }]);
  await submit(id);
  await h.json(`/v2/survey-requests/${id}/return`, { method: 'POST', as: staff, body: { reason: 'SECRET-REASON-TEXT' } });
  const events = (await sql(`SELECT action, payload::text AS payload FROM audit_events WHERE tenant_id = $1 AND action LIKE 'survey\\_%'`, [h.tenantId])).rows;
  assert.ok(events.length >= 6);
  for (const event of events) assert.doesNotMatch(event.payload, /SECRET-/u, event.action);
  const actions = new Set(events.map((event) => event.action));
  for (const action of ['survey_template.created', 'survey_template.published', 'survey_request.created', 'survey_request.sent', 'survey_request.submitted', 'survey_request.returned']) assert.ok(actions.has(action), action);
});

test('4. answers refused by kind: 422 with the code of the field, nothing stored', async () => {
  const { id } = await sentRequest('kinds-1');
  for (const bad of [{ questionCode: 'count', value: '3' }, { questionCode: 'count', value: -1 }, { questionCode: 'name', value: '' }, { questionCode: 'nope', value: 'x' }, { questionCode: 'name', subjectId: 'x', value: 'y' }]) {
    const response = await answer(id, [bad]);
    assert.equal(response.status, 422, JSON.stringify(bad));
  }
  assert.equal((await sql('SELECT count(*)::int AS n FROM survey_answers WHERE tenant_id = $1 AND request_id = $2', [h.tenantId, id])).rows[0].n, 0);
});

test('5. the matrix: no step out of order, and a published template cannot be edited', async () => {
  const t = await publishedTemplate('matrix-1');
  assert.equal((await h.json(`/v2/survey-templates/${t.id}`, { method: 'PUT', as: staff, body: (({ code, ...rest }) => rest)(template('matrix-1')) })).status, 409);
  const created = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: t.id, scopeKind: 'supplier', items: [{ supplierId: 'SUP-1' }] } });
  const id = created.body.items[0].id;
  assert.equal((await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as: staff })).status, 409);
  // a draft is invisible to the supplier and cannot be answered
  assert.equal((await answer(id, [{ questionCode: 'name', value: 'x' }])).status, 404);
  assert.equal((await h.json(`/v2/survey-requests/${id}/cancel`, { method: 'POST', as: staff })).status, 200);
  assert.equal((await h.json(`/v2/survey-requests/${id}/send`, { method: 'POST', as: staff })).status, 409);
  // an empty template is not published
  const empty = await h.json('/v2/survey-templates', { method: 'POST', as: staff, body: { code: 'empty-1', title: { en: 'E' } } });
  assert.equal((await h.json(`/v2/survey-templates/${empty.body.id}/publish`, { method: 'POST', as: staff })).status, 422);
});

test('6. a role that does not review cannot accept or return; a supplier cannot use the staff routes (negative controls)', async () => {
  const { id } = await sentRequest('roles-1');
  await answer(id, [{ questionCode: 'name', value: 'A' }, { questionCode: 'count', value: 1 }]);
  await submit(id);
  for (const as of ['packaging_editor', 'read_only_auditor', 'supplier_user']) {
    assert.ok([403, 404].includes((await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as })).status), as);
    assert.ok([403, 404].includes((await h.json('/v2/survey-templates', { method: 'POST', as, body: template('roles-x') })).status), as);
  }
  assert.equal((await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as: 'evidence_reviewer' })).status, 200);
});

test('7. creating requests is all or nothing, and a subject of another supplier refuses the whole call', async () => {
  const t = await publishedTemplate('bulk-1');
  const before = Number((await sql('SELECT count(*) AS n FROM survey_requests WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  const bad = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: t.id, scopeKind: 'packaging', items: [{ supplierId: 'SUP-1' }, { supplierId: 'SUP-2', subjectIds: ['PKG-NOT-OF-SUP-2'] }] } });
  assert.ok([404, 422].includes(bad.status), JSON.stringify(bad.body));
  assert.equal(Number((await sql('SELECT count(*) AS n FROM survey_requests WHERE tenant_id = $1', [h.tenantId])).rows[0].n), before, 'nothing was created');
  const unknown = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: t.id, scopeKind: 'supplier', items: [{ supplierId: 'SUP-1' }, { supplierId: 'NO-SUCH' }] } });
  assert.equal(unknown.status, 422);
  assert.equal(Number((await sql('SELECT count(*) AS n FROM survey_requests WHERE tenant_id = $1', [h.tenantId])).rows[0].n), before);
  const ok = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: t.id, scopeKind: 'supplier', items: [{ supplierId: 'SUP-1' }, { supplierId: 'SUP-2' }] } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.items.length, 2);
});

test('8. a survey answer changes no assessment input and no result', async () => {
  const snapshot = async () => ({
    changes: (await sql('SELECT packaging_id, changed_at, source FROM assessment_input_changes WHERE tenant_id = $1 ORDER BY packaging_id', [h.tenantId])).rows,
    results: Number((await sql('SELECT count(*) AS n FROM assessment_results WHERE tenant_id = $1', [h.tenantId])).rows[0].n),
  });
  const { id } = await sentRequest('inputs-1');
  const before = await snapshot();
  await answer(id, [{ questionCode: 'name', value: 'A' }, { questionCode: 'count', value: 1 }]);
  await submit(id);
  await h.json(`/v2/survey-requests/${id}/accept`, { method: 'POST', as: staff });
  assert.deepEqual(await snapshot(), before);
  // control: the snapshot does see a real input change
  await sql(`UPDATE packaging SET name = name || ' ' WHERE tenant_id = $1 AND id = (SELECT id FROM packaging WHERE tenant_id = $1 LIMIT 1)`, [h.tenantId]);
  assert.notDeepEqual((await snapshot()).changes, before.changes);
});

test('9. the CSV export neutralises a formula in an answer', async () => {
  const { id } = await sentRequest('csv-1');
  await answer(id, [{ questionCode: 'name', value: '=HYPERLINK("http://example.invalid","x")' }, { questionCode: 'count', value: 1 }]);
  await submit(id);
  const response = await h.raw(`/v2/survey-requests/${id}/export.csv`, { as: staff });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/csv/u);
  const text = await response.text();
  assert.doesNotMatch(text, /,=HYPERLINK/u);
  assert.doesNotMatch(text, /,"=HYPERLINK/u);
  assert.match(text, /'=HYPERLINK/u);
});

test('10. the database refuses what the application would not do (guards, with a control)', async () => {
  const { id } = await sentRequest('db-guards-1');
  await answer(id, [{ questionCode: 'name', value: 'A' }, { questionCode: 'count', value: 1 }]);
  await submit(id);
  const run = async (text, values) => {
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true), set_config('openppwr.actor_id', $2, true)`, [h.tenantId, h.actorId]);
      await client.query(text, values);
      await client.query('COMMIT');
      return 'ok';
    } catch (error) { await client.query('ROLLBACK').catch(() => null); return error.code ?? error.message; } finally { client.release(); }
  };
  // a submitted round: no change of an answer, no delete
  assert.notEqual(await run(`UPDATE survey_answers SET value = '"x"'::jsonb WHERE tenant_id = $1 AND request_id = $2`, [h.tenantId, id]), 'ok');
  assert.notEqual(await run('DELETE FROM survey_answers WHERE tenant_id = $1 AND request_id = $2', [h.tenantId, id]), 'ok');
  // no delete of a request, a round or a template
  assert.notEqual(await run('DELETE FROM survey_requests WHERE tenant_id = $1 AND id = $2', [h.tenantId, id]), 'ok');
  assert.notEqual(await run('DELETE FROM survey_rounds WHERE tenant_id = $1 AND request_id = $2', [h.tenantId, id]), 'ok');
  // staff cannot write an answer
  assert.notEqual(await run(`INSERT INTO survey_answers (tenant_id, request_id, round, question_code, subject_id, value, answered_by) VALUES ($1, $2, 1, 'note', '', '"x"'::jsonb, $3)`, [h.tenantId, id, h.actorId]), 'ok');
  // control: reading is allowed through the same path
  assert.equal(await run('SELECT 1 FROM survey_requests WHERE tenant_id = $1 AND id = $2', [h.tenantId, id]), 'ok');
});
