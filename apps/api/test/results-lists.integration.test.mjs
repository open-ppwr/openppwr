// L2 / U4 server side: the result and gap lists carry what a person needs to act (packaging name, missing inputs
// and evidence, the explanation in the request language) and can be filtered; the unfiltered response is unchanged.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { importCatalog, makeClient, reassessGap, runAssessment, startTestAssessor } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identities; let client; let assessor;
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
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  identities = (await created.json()).identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  // The import answers 200 in v2 (an import run), and the assessment is a job of the assessor.
  assert.equal((await importCatalog(client, createAcmeValidJsonImportV2(), { key: 'results-lists' })).status, 200);
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body).slice(0, 300));
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end(); await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('assessment rows carry packaging name, missing inputs/evidence and a translated explanation; the old fields remain', async () => {
  const all = await call('/v2/assessments?limit=500');
  assert.equal(all.status, 200);
  assert.ok(all.body.items.length > 0);
  for (const field of ['id', 'packagingId', 'ruleId', 'ruleVersion', 'supersedesId', 'status', 'evaluatedAt', 'outcome', 'explanationJson', 'evidenceIds']) assert.ok(field in all.body.items[0], `old field ${field} kept`);
  for (const field of ['packagingName', 'missingInputs', 'missingEvidence', 'messages']) assert.ok(field in all.body.items[0], `new field ${field}`);
  const unknown = all.body.items.find((row) => row.outcome === 'UNKNOWN');
  assert.ok(unknown, 'the demo data yields an UNKNOWN row');
  assert.ok(unknown.missingEvidence.length + unknown.missingInputs.length > 0);
  const pl = await call(`/v2/assessments?outcome=UNKNOWN&limit=500`, { locale: 'pl' });
  const en = await call(`/v2/assessments?outcome=UNKNOWN&limit=500`, { locale: 'en' });
  assert.match(pl.body.items[0].messages[0], /Brakuje/u);
  assert.match(en.body.items[0].messages[0], /missing/iu);
  assert.notEqual(pl.body.items[0].messages[0], en.body.items[0].messages[0]);
});

test('filters narrow by outcome, packaging and rule; unmatched filters return nothing; bad filter values are refused', async () => {
  const all = (await call('/v2/assessments?limit=500')).body.items;
  const outcomes = new Set(all.map((row) => row.outcome));
  for (const outcome of outcomes) {
    const filtered = (await call(`/v2/assessments?outcome=${outcome}&limit=500`)).body.items;
    assert.equal(filtered.length, all.filter((row) => row.outcome === outcome).length, outcome);
    assert.ok(filtered.every((row) => row.outcome === outcome));
  }
  const first = all[0];
  const byPackaging = (await call(`/v2/assessments?packagingId=${encodeURIComponent(first.packagingId)}&limit=500`)).body.items;
  assert.ok(byPackaging.length > 0 && byPackaging.every((row) => row.packagingId === first.packagingId));
  const byRule = (await call(`/v2/assessments?ruleId=${encodeURIComponent(first.ruleId)}&limit=500`)).body.items;
  assert.equal(byRule.length, all.filter((row) => row.ruleId === first.ruleId).length);
  assert.equal((await call('/v2/assessments?packagingId=NO-SUCH-PKG')).body.items.length, 0);
  // `sort` is not a parameter of the assessment list in v2 (the order is fixed, newest first), so `sort=oldest` is no longer a refused value. `current=false` is a valid value in v2 (it lists the history), so it is not among the refused ones. A bad filter is a 400 of the strict query, before the handler.
  for (const bad of ['outcome=MAYBE', 'packagingId[]=a', 'current=maybe',  `ruleId=${'x'.repeat(200)}`]) {
    const refused = await call(`/v2/assessments?${bad}`);
    assert.equal(refused.status, 400, bad);
    assert.equal(refused.body.error.code, 'QUERY_PARAMETER_INVALID', bad);
  }
  const newest = (await call('/v2/assessments?limit=500')).body.items;
  assert.equal(newest.length, all.length);
  assert.ok(newest[0].evaluatedAt >= newest[newest.length - 1].evaluatedAt);
});

test('current=true hides an assessment once a later one supersedes it (positive and negative)', async () => {
  const gaps = (await call('/v2/gaps?limit=500')).body.items;
  assert.ok(gaps.length > 0);
  const gap = gaps[0];
  const before = (await call(`/v2/assessments?packagingId=${encodeURIComponent(gap.packagingId)}&ruleId=${encodeURIComponent(gap.ruleId)}&current=true&limit=500`)).body.items;
  assert.equal(before.length, 1);
  assert.equal((await call(`/v2/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: identities.compliance_manager.id } })).status, 200);
  assert.equal((await call(`/v2/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: 'Synthetic', packagingPatch: { recycledContentPct: 40 } } })).status, 200);
  // The reassessment is a job of the assessor (a run of the subject of the gap).
  assert.equal((await reassessGap(client, assessor, gap.id)).status, 201);
  // v2 lists the current assessments by default; the history is `current=false`.
  const all = (await call(`/v2/assessments?packagingId=${encodeURIComponent(gap.packagingId)}&ruleId=${encodeURIComponent(gap.ruleId)}&current=false&limit=500`)).body.items;
  const current = (await call(`/v2/assessments?packagingId=${encodeURIComponent(gap.packagingId)}&ruleId=${encodeURIComponent(gap.ruleId)}&current=true&limit=500`)).body.items;
  assert.ok(all.length >= 2, 'history keeps both');
  assert.equal(current.length, 1, 'only the newest is current');
  assert.ok(!current.some((row) => row.id === before[0].id), 'the superseded assessment is hidden');
});

test('gap rows carry outcome, missing items, packaging name and translated explanation; status and packaging filters work', async () => {
  const gaps = (await call('/v2/gaps?limit=500', { locale: 'de' })).body.items;
  assert.ok(gaps.length > 0);
  for (const field of ['id', 'packagingId', 'ruleId', 'ruleVersion', 'deduplicationKey', 'status', 'ownerId', 'historyJson', 'outcome', 'packagingName', 'missingInputs', 'missingEvidence', 'messages']) assert.ok(field in gaps[0], field);
  const status = gaps[0].status;
  const byStatus = (await call(`/v2/gaps?status=${status}&limit=500`)).body.items;
  assert.equal(byStatus.length, gaps.filter((row) => row.status === status).length);
  const byPackaging = (await call(`/v2/gaps?packagingId=${encodeURIComponent(gaps[0].packagingId)}&limit=500`)).body.items;
  assert.ok(byPackaging.every((row) => row.packagingId === gaps[0].packagingId));
  assert.equal((await call('/v2/gaps?status=bogus')).status, 400);
});

test('a supplier sees only own packaging through the filters too', async () => {
  const supplier = await call('/v2/assessments?limit=500', { as: 'supplier_user' });
  const full = (await call('/v2/assessments?limit=500')).body.items;
  assert.equal(supplier.status, 200);
  assert.ok(supplier.body.items.length < full.length, 'a supplier sees a subset');
  const other = full.find((row) => !supplier.body.items.some((mine) => mine.packagingId === row.packagingId));
  if (other) assert.equal((await call(`/v2/assessments?packagingId=${encodeURIComponent(other.packagingId)}`, { as: 'supplier_user' })).body.items.length, 0, 'filter cannot reach foreign packaging');
});
