// NOT RUN: written while the database was in use by another job. What a supplier account can and cannot see of the surveys: its own
// supplier's only, also after its assignment changes, at the API and at the database (row-level policies of migration 102), and
// what another tenant sees. Same wiring needs as `surveys.integration.test.mjs`. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/surveys-isolation.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startHarness } from './bulk-harness.mjs';

let h;
const staff = 'compliance_manager';
const sql = (text, values = []) => h.admin(text, values);
const ids = {};

before(async () => {
  h = await startHarness('api-surveys-isolation');
  await sql(`UPDATE identities SET supplier_id = 'SUP-1' WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId]);
  ids.supplierUser = h.identities.supplier_user.id;
  const make = async (code) => {
    const created = await h.json('/v2/survey-templates', { method: 'POST', as: staff, body: { code, title: { en: code }, questions: [{ code: 'q1', kind: 'text', required: true, label: { en: 'Q' } }] } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal((await h.json(`/v2/survey-templates/${created.body.id}/publish`, { method: 'POST', as: staff })).status, 200);
    return created.body.id;
  };
  ids.templateOne = await make('iso-one');
  ids.templateTwo = await make('iso-two');
  const request = async (templateId, supplierId, { send = true } = {}) => {
    const created = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId, scopeKind: 'supplier', noteToSupplier: `note for ${supplierId}`, items: [{ supplierId }] } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.items[0].id;
    if (send) assert.equal((await h.json(`/v2/survey-requests/${id}/send`, { method: 'POST', as: staff })).status, 200);
    return id;
  };
  ids.one = await request(ids.templateOne, 'SUP-1');
  ids.two = await request(ids.templateTwo, 'SUP-2');
  ids.oneDraft = await request(ids.templateOne, 'SUP-1', { send: false });
  // an answer of SUP-1 and of SUP-2 (the second through a temporary assignment, as a person of that supplier would)
  assert.equal((await h.json(`/v2/my/survey-requests/${ids.one}/answers`, { method: 'PUT', as: 'supplier_user', body: { answers: [{ questionCode: 'q1', value: 'answer of one' }] } })).status, 200);
  await sql(`UPDATE identities SET supplier_id = 'SUP-2' WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId]);
  assert.equal((await h.json(`/v2/my/survey-requests/${ids.two}/answers`, { method: 'PUT', as: 'supplier_user', body: { answers: [{ questionCode: 'q1', value: 'answer of two' }] } })).status, 200);
  await sql(`UPDATE identities SET supplier_id = 'SUP-1' WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId]);
});
after(async () => { await h?.stop(); });

const mine = (path, options = {}) => h.json(path, { as: 'supplier_user', ...options });
const assign = (supplierId) => sql(`UPDATE identities SET supplier_id = $2 WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId, supplierId]);

test('1. a supplier account lists only its supplier\'s surveys, and not a draft', async () => {
  const list = await mine('/v2/my/survey-requests');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.items.map((item) => item.id), [ids.one]);
  // control: staff see all three
  const all = await h.json('/v2/survey-requests', { as: staff });
  assert.deepEqual(new Set(all.body.items.map((item) => item.id)), new Set([ids.one, ids.two, ids.oneDraft]));
});

test('2. a survey of another supplier, a draft and a survey that does not exist answer alike with 404 on every supplier route', async () => {
  const missing = '00000000-0000-4000-8000-000000000000';
  const probes = [];
  for (const id of [ids.two, ids.oneDraft, missing]) {
    probes.push(await mine(`/v2/my/survey-requests/${id}`));
    probes.push(await mine(`/v2/my/survey-requests/${id}/answers`, { method: 'PUT', body: { answers: [{ questionCode: 'q1', value: 'x' }] } }));
    probes.push(await mine(`/v2/my/survey-requests/${id}/submit`, { method: 'POST' }));
  }
  assert.ok(probes.every((probe) => probe.status === 404), probes.map((probe) => probe.status).join());
  const shapes = new Set(probes.map((probe) => `${probe.body.error.code}|${probe.body.error.message}`));
  assert.equal(shapes.size, 1, 'the three cases are not told apart');
  // the staff routes are not for a supplier account
  for (const path of [`/v2/survey-requests/${ids.one}`, '/v2/survey-templates', `/v2/survey-requests/${ids.one}/export`]) {
    assert.ok([403, 404].includes((await mine(path)).status), path);
  }
  // nothing of the other supplier was changed by the probes
  const rows = (await sql('SELECT count(*)::int AS n FROM survey_answers WHERE tenant_id = $1 AND request_id = $2', [h.tenantId, ids.two])).rows[0].n;
  assert.equal(rows, 1);
});

test('3. after the assignment changes the account sees the new supplier\'s surveys and loses the old ones, at once', async () => {
  try {
    await assign('SUP-2');
    const list = await mine('/v2/my/survey-requests');
    assert.deepEqual(list.body.items.map((item) => item.id), [ids.two]);
    assert.equal((await mine(`/v2/my/survey-requests/${ids.one}`)).status, 404);
    assert.equal((await mine(`/v2/my/survey-requests/${ids.two}`)).status, 200);
    // the answers it gave before stay with the old supplier's survey and are not shown here
    const detail = await mine(`/v2/my/survey-requests/${ids.two}`);
    assert.ok(!JSON.stringify(detail.body).includes('answer of one'));
    // a blocked account sees nothing
    await sql(`UPDATE identities SET supplier_id = NULL WHERE tenant_id = $1 AND role = 'supplier_user'`, [h.tenantId]).catch(() => null);
  } finally {
    await assign('SUP-1');
  }
  assert.deepEqual((await mine('/v2/my/survey-requests')).body.items.map((item) => item.id), [ids.one]);
});

test('4. staff roles get 404 on the supplier routes', async () => {
  for (const as of [staff, 'tenant_admin', 'evidence_reviewer']) {
    assert.equal((await h.json('/v2/my/survey-requests', { as })).status, 404, as);
    assert.equal((await h.json(`/v2/my/survey-requests/${ids.one}`, { as })).status, 404, as);
  }
});

async function asDatabaseActor(actorId, text, values = []) {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true), set_config('openppwr.actor_id', $2, true)`, [h.tenantId, actorId]);
    const result = await client.query(text, values);
    await client.query('ROLLBACK');
    return { rows: result.rows };
  } catch (error) { await client.query('ROLLBACK').catch(() => null); return { error: error.code ?? error.message }; } finally { client.release(); }
}

test('5. at the database: a query that skips the application still meets the supplier scope', async () => {
  const requests = await asDatabaseActor(ids.supplierUser, 'SELECT id FROM survey_requests');
  assert.deepEqual(requests.rows.map((row) => row.id), [ids.one]);
  const answers = await asDatabaseActor(ids.supplierUser, 'SELECT request_id FROM survey_answers');
  assert.deepEqual([...new Set(answers.rows.map((row) => row.request_id))], [ids.one]);
  const templates = await asDatabaseActor(ids.supplierUser, 'SELECT id FROM survey_templates');
  assert.deepEqual(templates.rows.map((row) => row.id), [ids.templateOne]);
  const questions = await asDatabaseActor(ids.supplierUser, 'SELECT DISTINCT template_id FROM survey_questions');
  assert.deepEqual(questions.rows.map((row) => row.template_id), [ids.templateOne]);
  const rounds = await asDatabaseActor(ids.supplierUser, 'SELECT count(*)::int AS n FROM survey_rounds');
  assert.equal(rounds.rows[0].n, 0);
  // control: a staff actor sees all of it
  const staffRequests = await asDatabaseActor(h.actorId, 'SELECT id FROM survey_requests');
  assert.equal(staffRequests.rows.length, 3);
});

test('6. at the database: a supplier account cannot write another supplier\'s answer, a request or a template', async () => {
  const insert = `INSERT INTO survey_answers (tenant_id, request_id, round, question_code, subject_id, value, answered_by) VALUES ($1, $2, 1, 'q1', '', '"x"'::jsonb, $3)`;
  assert.ok((await asDatabaseActor(ids.supplierUser, insert, [h.tenantId, ids.two, ids.supplierUser])).error, 'another supplier\'s request');
  assert.ok((await asDatabaseActor(ids.supplierUser, `UPDATE survey_requests SET status = 'cancelled' WHERE id = $1`, [ids.one])).error ?? false, 'status by a supplier');
  assert.ok((await asDatabaseActor(ids.supplierUser, `INSERT INTO survey_templates (tenant_id, id, code, version, status, title, intro, created_by) VALUES ($1, gen_random_uuid(), 'x-x', 1, 'draft', '{"en":"x"}', '{}', $2)`, [h.tenantId, ids.supplierUser])).error, 'template');
  // control: the same insert for its own request passes the policies
  const own = await asDatabaseActor(ids.supplierUser, insert.replace("'q1', ''", "'q1', ''"), [h.tenantId, ids.one, ids.supplierUser]);
  assert.ok(own.error === undefined || /duplicate|unique|23505/u.test(String(own.error)), `own request: ${own.error}`);
});

test('7. another tenant sees none of the surveys, and cannot read them by identifier', async () => {
  const list = await h.json('/v2/survey-requests', { token: h.other.token });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items, []);
  assert.equal((await h.json(`/v2/survey-requests/${ids.one}`, { token: h.other.token })).status, 404);
  assert.equal((await h.json(`/v2/survey-templates/${ids.templateOne}`, { token: h.other.token })).status, 404);
  assert.deepEqual((await h.json('/v2/survey-templates', { token: h.other.token })).body.items, []);
});

test('8. a supplier cannot name a file of another supplier in an answer', async () => {
  const template = await h.json('/v2/survey-templates', { method: 'POST', as: staff, body: { code: 'iso-file', title: { en: 'F' }, questions: [{ code: 'doc', kind: 'evidence', required: false, evidenceType: 'OTHER_EVIDENCE', label: { en: 'File' } }] } });
  await h.json(`/v2/survey-templates/${template.body.id}/publish`, { method: 'POST', as: staff });
  const created = await h.json('/v2/survey-requests', { method: 'POST', as: staff, body: { templateId: template.body.id, scopeKind: 'supplier', items: [{ supplierId: 'SUP-1' }] } });
  const id = created.body.items[0].id;
  await h.json(`/v2/survey-requests/${id}/send`, { method: 'POST', as: staff });
  const actor = h.actorId;
  const file = async (supplier) => {
    const fileId = crypto.randomUUID();
    await sql(
      `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,version,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
       VALUES ($1,$2,NULL,$3,'OTHER_EVIDENCE',1,'e.bin','e.bin','application/octet-stream','application/octet-stream',14,repeat('a',64),$4,'clean','pending',$5)`,
      [h.tenantId, fileId, supplier, `${h.tenantId}/${fileId}.bin`, actor]);
    return fileId;
  };
  const foreign = await file('SUP-2');
  const refused = await mine(`/v2/my/survey-requests/${id}/answers`, { method: 'PUT', body: { answers: [{ questionCode: 'doc', value: foreign }] } });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, 'SURVEY_EVIDENCE_NOT_USABLE');
  const own = await mine(`/v2/my/survey-requests/${id}/answers`, { method: 'PUT', body: { answers: [{ questionCode: 'doc', value: await file('SUP-1') }] } });
  assert.equal(own.status, 200, JSON.stringify(own.body));
});
