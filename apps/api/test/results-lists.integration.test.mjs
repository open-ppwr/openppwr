// L2 / U4 server side: the result and gap lists carry what a person needs to act (packaging name, missing inputs
// and evidence, the explanation in the request language) and can be filtered; the unfiltered response is unchanged.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeValidJsonImport } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';

let database; let pool; let server; let baseUrl; let identities;
const storageRoot = resolve('.runtime-test', `results-lists-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body, locale, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json', ...(locale ? { 'accept-language': locale } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed };
}

before(async () => {
  database = await startTestDatabase('api-results-lists');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = randomBytes(24).toString('hex');
  const app = createApp({ pool, bootstrapToken: secret, storageRoot });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v1/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  identities = (await created.json()).identities;
  assert.equal((await call('/v1/imports', { as: 'packaging_editor', method: 'POST', headers: { 'idempotency-key': 'results-lists' }, body: createAcmeValidJsonImport() })).status, 201);
  const run = await call('/v1/assessments/run', { method: 'POST', body: {} });
  assert.equal(run.status, 201, JSON.stringify(run.body));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end(); await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('assessment rows carry packaging name, missing inputs/evidence and a translated explanation; the old fields remain', async () => {
  const all = await call('/v1/assessments?limit=500');
  assert.equal(all.status, 200);
  assert.ok(all.body.items.length > 0);
  for (const field of ['id', 'packaging_id', 'rule_id', 'rule_version', 'supersedes_id', 'status', 'evaluated_at', 'outcome', 'explanation', 'evidence_ids']) assert.ok(field in all.body.items[0], `old field ${field} kept`);
  for (const field of ['packaging_name', 'missing_inputs', 'missing_evidence', 'localized_explanation']) assert.ok(field in all.body.items[0], `new field ${field}`);
  const unknown = all.body.items.find((row) => row.outcome === 'UNKNOWN');
  assert.ok(unknown, 'the demo data yields an UNKNOWN row');
  assert.ok(unknown.missing_evidence.length + unknown.missing_inputs.length > 0);
  const pl = await call(`/v1/assessments?outcome=UNKNOWN&limit=500`, { locale: 'pl' });
  const en = await call(`/v1/assessments?outcome=UNKNOWN&limit=500`, { locale: 'en' });
  assert.match(pl.body.items[0].localized_explanation[0].message, /Brakuje/u);
  assert.match(en.body.items[0].localized_explanation[0].message, /missing/iu);
  assert.notEqual(pl.body.items[0].localized_explanation[0].message, en.body.items[0].localized_explanation[0].message);
});

test('filters narrow by outcome, packaging and rule; unmatched filters return nothing; bad filter values are refused', async () => {
  const all = (await call('/v1/assessments?limit=500')).body.items;
  const outcomes = new Set(all.map((row) => row.outcome));
  for (const outcome of outcomes) {
    const filtered = (await call(`/v1/assessments?outcome=${outcome}&limit=500`)).body.items;
    assert.equal(filtered.length, all.filter((row) => row.outcome === outcome).length, outcome);
    assert.ok(filtered.every((row) => row.outcome === outcome));
  }
  const first = all[0];
  const byPackaging = (await call(`/v1/assessments?packagingId=${encodeURIComponent(first.packaging_id)}&limit=500`)).body.items;
  assert.ok(byPackaging.length > 0 && byPackaging.every((row) => row.packaging_id === first.packaging_id));
  const byRule = (await call(`/v1/assessments?ruleId=${encodeURIComponent(first.rule_id)}&limit=500`)).body.items;
  assert.equal(byRule.length, all.filter((row) => row.rule_id === first.rule_id).length);
  assert.equal((await call('/v1/assessments?packagingId=NO-SUCH-PKG')).body.items.length, 0);
  for (const bad of ['outcome=MAYBE', 'packagingId[]=a', 'current=false', 'sort=oldest', `ruleId=${'x'.repeat(200)}`]) {
    const refused = await call(`/v1/assessments?${bad}`);
    assert.equal(refused.status, 422, bad);
    assert.equal(refused.body.error.code, 'ANNEX_FIELD_INVALID', bad);
  }
  const newest = (await call('/v1/assessments?sort=newest&limit=500')).body.items;
  assert.equal(newest.length, all.length);
  assert.ok(newest[0].evaluated_at >= newest[newest.length - 1].evaluated_at);
});

test('current=true hides an assessment once a later one supersedes it (positive and negative)', async () => {
  const gaps = (await call('/v1/gaps?limit=500')).body.items;
  assert.ok(gaps.length > 0);
  const gap = gaps[0];
  const before = (await call(`/v1/assessments?packagingId=${encodeURIComponent(gap.packaging_id)}&ruleId=${encodeURIComponent(gap.rule_id)}&current=true&limit=500`)).body.items;
  assert.equal(before.length, 1);
  assert.equal((await call(`/v1/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: identities.compliance_manager.id } })).status, 200);
  assert.equal((await call(`/v1/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: 'Synthetic', packagingPatch: { recycledContentPct: 40 } } })).status, 200);
  assert.equal((await call(`/v1/gaps/${gap.id}/reassess`, { method: 'POST' })).status, 201);
  const all = (await call(`/v1/assessments?packagingId=${encodeURIComponent(gap.packaging_id)}&ruleId=${encodeURIComponent(gap.rule_id)}&limit=500`)).body.items;
  const current = (await call(`/v1/assessments?packagingId=${encodeURIComponent(gap.packaging_id)}&ruleId=${encodeURIComponent(gap.rule_id)}&current=true&limit=500`)).body.items;
  assert.ok(all.length >= 2, 'history keeps both');
  assert.equal(current.length, 1, 'only the newest is current');
  assert.ok(!current.some((row) => row.id === before[0].id), 'the superseded assessment is hidden');
});

test('gap rows carry outcome, missing items, packaging name and translated explanation; status and packaging filters work', async () => {
  const gaps = (await call('/v1/gaps?limit=500', { locale: 'de' })).body.items;
  assert.ok(gaps.length > 0);
  for (const field of ['id', 'packaging_id', 'rule_id', 'rule_version', 'deduplication_key', 'status', 'owner_id', 'history', 'outcome', 'packaging_name', 'missing_inputs', 'missing_evidence', 'localized_explanation']) assert.ok(field in gaps[0], field);
  const status = gaps[0].status;
  const byStatus = (await call(`/v1/gaps?status=${status}&limit=500`)).body.items;
  assert.equal(byStatus.length, gaps.filter((row) => row.status === status).length);
  const byPackaging = (await call(`/v1/gaps?packagingId=${encodeURIComponent(gaps[0].packaging_id)}&limit=500`)).body.items;
  assert.ok(byPackaging.every((row) => row.packaging_id === gaps[0].packaging_id));
  assert.equal((await call('/v1/gaps?status=bogus')).status, 422);
});

test('a supplier sees only own packaging through the filters too', async () => {
  const supplier = await call('/v1/assessments?limit=500', { as: 'supplier_user' });
  const full = (await call('/v1/assessments?limit=500')).body.items;
  assert.equal(supplier.status, 200);
  assert.ok(supplier.body.items.length < full.length, 'a supplier sees a subset');
  const other = full.find((row) => !supplier.body.items.some((mine) => mine.packaging_id === row.packaging_id));
  if (other) assert.equal((await call(`/v1/assessments?packagingId=${encodeURIComponent(other.packaging_id)}`, { as: 'supplier_user' })).body.items.length, 0, 'filter cannot reach foreign packaging');
});
