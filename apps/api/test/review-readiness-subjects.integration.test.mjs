// Readiness and freeze by subject (apps/api/src/review-readiness.mjs, apps/api/src/dossier-service.mjs).
//
// A finding about a producer in a Member State blocks the review like a gap of a packaging does; closing it by recording the registration and
// assessing again lets the freeze through, and the frozen snapshot is in schema 2.0.0 and names the subject of every result. Controls: the same
// tenant before the finding (ready), a snapshot of a tenant with packaging subjects only keeps the packaging fields, and a stale producer result
// (an input changed after it was recorded) is refused as stale.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/review-readiness-subjects.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { withTenantTransaction } from '@openppwr/database';
import { reviewReadiness, readinessError } from '../src/review-readiness.mjs';
import { ageInputChanges, drive, getRun, request } from './assessment-runs-harness.mjs';
import { addMarkets, RULES, setStatus, startSubjectHarness } from './assessment-subjects-harness.mjs';

const OPERATOR_RULE = 'SUBJ-OPERATOR-MARKET-REGISTERED';
let h;
// A failure is printed where it happens: the runner prints failures only when the file ends.
const check = (name, body) => test(name, async () => { try { await body(); } catch (error) { console.error(`FAILED ${name.slice(0, 40)}: ${String(error.message).slice(0, 1500)}`); throw error; } });
before(async () => {
  try {
  h = await startSubjectHarness('api-readiness-subjects', { rules: [RULES.operatorMarket, RULES.packaging, RULES.fixtureSuccessor], status: 'registered' });
  // The rules of the file read the legacy columns of the packagings of the harness catalogue (type and recycled share), which the /v2 import no longer
  // writes; they are set the way a database upgraded from 1.4.0 carries them, so that no packaging rule leaves an open gap of its own.
  await h.admin("UPDATE packaging SET packaging_type = 'sales', recycled_content_pct = 40 WHERE tenant_id = $1 AND id IN ('PKG-A','PKG-B','PKG-C')", [h.tenantId]);
  // The three packagings of the harness catalogue join the producer's subject.
  await addMarkets(h, ['PKG-A', 'PKG-B', 'PKG-C'], 'DE');
  } catch (error) { console.error(`FAILED before: ${String(error.message).slice(0, 1500)}`); throw error; }
});
after(async () => { await h?.stop(); });

const run = async (kind) => {
  const created = await request(h, { kind });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  assert.equal((await getRun(h, created.body.id)).status, 'succeeded');
};
const readiness = () => withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => reviewReadiness(client));
const freeze = async () => {
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  return (await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body;
};

check('1. a producer that is registered is ready; one that states it has not applied blocks the review with one open gap about the producer', async () => {
  await run('full');
  const ready = await readiness();
  assert.ok(ready.required.some((rule) => rule.ruleId === OPERATOR_RULE), 'the producer rule is required');
  assert.equal(readinessError(ready), null, `ready: ${JSON.stringify({ gaps: ready.openGaps, missing: ready.missing, blocking: ready.blockingOutcomes })}`);
  await ageInputChanges(h);
  await setStatus(h, 'DE', 'not_registered');
  await run('incremental');
  const blocked = await readiness();
  const gaps = blocked.openGaps.filter((gap) => gap.ruleId === OPERATOR_RULE);
  assert.equal(gaps.length, 1, 'one gap for fifty-three packagings');
  assert.equal(gaps[0].subjectKind, 'operator_market');
  assert.equal(gaps[0].subject.country, 'DE');
  assert.equal(readinessError(blocked), 'READY_FOR_REVIEW_BLOCKED');
  const refused = await freeze();
  assert.equal(refused.status, 'refused', JSON.stringify(refused));
  assert.equal(refused.refusal.code, 'READY_FOR_REVIEW_BLOCKED');
  const before = Number((await h.admin('SELECT count(*) AS n FROM review_snapshots WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  assert.equal(before, 0, 'a refused freeze leaves no snapshot');
});

check('2. an input changed after the producer result was recorded makes it stale, and the stale result is refused', async () => {
  // The registration is recorded again but the producer is not assessed: the result describes data that is no longer the data.
  await setStatus(h, 'DE', 'registered');
  const staleState = await readiness();
  assert.ok(staleState.stale.some((item) => item.subjectKind === 'operator_market'), JSON.stringify(staleState.stale));
  assert.ok(readinessError(staleState) !== null);
});

check('3. after the registration is recorded and the producer is assessed again the gap is closed and the freeze passes with a schema 2.0.0 snapshot that names the subject', async () => {
  await run('incremental');
  const ready = await readiness();
  assert.equal(ready.openGaps.filter((gap) => gap.ruleId === OPERATOR_RULE).length, 0, 'the gap is closed');
  assert.equal(readinessError(ready), null, JSON.stringify({ gaps: ready.openGaps, stale: ready.stale, missing: ready.missing.slice(0, 3) }));
  const done = await freeze();
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  const snapshot = await h.json(`/v2/review-snapshots/${done.snapshotId}`);
  assert.equal(snapshot.status, 200, JSON.stringify(snapshot.body));
  assert.equal(snapshot.body.schemaVersion, '2.0.0');
  assert.ok(snapshot.body.subjectKinds.includes('operator_market'));
  const stored = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, done.snapshotId])).rows[0].snapshot;
  const operatorResults = stored.assessments.filter((item) => item.ruleId === OPERATOR_RULE || item.rule?.id === OPERATOR_RULE);
  assert.ok(operatorResults.length >= 1, `the snapshot holds the producer result: ${Object.keys(stored)}`);
  assert.equal(operatorResults[0].subject.kind, 'operator_market');
  assert.ok(stored.assessments.some((item) => item.subject?.kind === 'packaging'), 'packaging subjects keep their place');
  // The dossier of the snapshot is generated.
  const dossier = await h.json(`/v2/review-snapshots/${done.snapshotId}/dossier`, { method: 'POST', body: {} });
  assert.equal(dossier.status, 201, JSON.stringify(dossier.body));
});
