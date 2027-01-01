// The dossier of a frozen review in schema 2 and in schema 1 (apps/api/src/dossier-service.mjs, migration 110).
//
//   * a review frozen now is in schema 2.4.0, states `legacy` on every packaging and the format of the package of every rule that came from one, and its column
//     `schema_version` says so;
//   * the ZIP built from it verifies against the digest recorded at the freeze, and does not verify against another digest or when a result is replaced;
//   * a frozen review in schema 1 gives, through the service, the archive the frozen schema 1 renderer gives, byte for byte;
//   * a schema that is not known and a snapshot that does not fit schema 2 are refused with their own code and status 422, not a 500.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/dossier-schema2.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { buildDossierArtifacts as buildSchema1 } from '../../../packages/dossier/src/v1/index.mjs';
import { buildDossierArtifacts, stableStringify, verifyDossierArchive } from '@openppwr/dossier';
import { dossierBuildBusy, dossierBuildHooks } from '../src/dossier-service.mjs';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, startSubjectHarness } from './assessment-subjects-harness.mjs';

let h; let frozen;
before(async () => {
  h = await startSubjectHarness('api-dossier-schema2', { rules: [RULES.operatorMarket, RULES.packaging, RULES.fixtureSuccessor], status: 'registered', count: 5 });
});
after(async () => { await h?.stop(); });

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const zipOf = (snapshotId) => readFile(resolve(h.storageRoot, h.tenantId, 'dossiers', snapshotId, 'dossier.zip'));
const insertSnapshot = async (snapshot) => {
  const id = randomUUID();
  const text = stableStringify(snapshot);
  await h.admin(`INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,$2,'en','test',now(),$3,$4::jsonb,$5)`, [h.tenantId, id, h.actorId, text, sha256(text)]);
  return id;
};

test('1. a review frozen now, with results about an operator, is in schema 2.4.0 with legacy and package format stated, and the column says so', async () => {
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) SELECT $1,gen_random_uuid(),id,'DE','first_market',DATE '2026-09-01','recorded',$2 FROM packaging WHERE id LIKE 'PKG-%'`, [h.tenantId, h.actorId]);
  await h.admin(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by) SELECT $1,gen_random_uuid(),m.packaging_id,m.id,'DE',$3,true,$2 FROM packaging_markets m WHERE m.tenant_id=$1 AND m.packaging_id LIKE 'PKG-%'`, [h.tenantId, h.actorId, h.operators.producer]);
  // The recycled content is stated, so that the rules that read it do not end in UNKNOWN and block the freeze.
  await h.admin('UPDATE packaging SET recycled_content_pct = 35 WHERE tenant_id = $1', [h.tenantId]);
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202);
  await drive(h.assessor());
  // A review is frozen by a job (there is no synchronous freeze): request it, let the assessor work it, read the snapshot it names.
  const freeze = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(freeze.status, 202, JSON.stringify(freeze.body));
  await drive(h.assessor());
  const job = (await h.json(`/v2/review-freeze-runs/${freeze.body.id}`)).body;
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  const made = await h.json(`/v2/review-snapshots/${job.snapshotId}`);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.manifestSha256, null, 'no dossier yet: no manifest hash');
  frozen = made.body;
  const row = (await h.admin('SELECT schema_version, snapshot, snapshot_sha256 FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0];
  assert.equal(row.schema_version, '2.4.0');
  assert.ok(row.snapshot.subjectNames.length > 0, 'the operators of the results are named');
  assert.equal(row.snapshot_sha256, frozen.snapshotSha256);
  assert.ok(row.snapshot.packaging.length > 0 && row.snapshot.packaging.every((item) => item.legacy && 'country' in item.legacy && 'packagingType' in item.legacy && 'recycledContentPct' in item.legacy), 'legacy on every packaging');
  const formats = new Map(row.snapshot.rules.map((rule) => [rule.rule_id, rule.packageFormat]));
  assert.equal(formats.get('SUBJ-OPERATOR-MARKET-REGISTERED'), 'rule-package-2');
  assert.ok(!('effect' in (row.snapshot.assessments[0] ?? {})), 'the effect of a result is not invented: no source stores it');
  // Negative control: the column of a snapshot of another schema is that schema.
  const other = await insertSnapshot({ schemaVersion: '1.4.0' });
  assert.equal((await h.admin('SELECT schema_version FROM review_snapshots WHERE id = $1', [other])).rows[0].schema_version, '1.4.0');
});

test('2. the ZIP of the frozen review verifies against the recorded digest, and not against another or with a replaced result', async () => {
  const dossier = await h.json(`/v2/review-snapshots/${frozen.id}/dossier`, { method: 'POST', body: {} });
  assert.equal(dossier.status, 201, JSON.stringify(dossier.body));
  const zip = await zipOf(frozen.id);
  const verified = await verifyDossierArchive(zip, { expectedSnapshotSha256: frozen.snapshotSha256 });
  assert.equal(verified.valid, true, JSON.stringify(verified.checks?.filter?.((item) => !item.ok) ?? verified));
  // The manifest hash in the response is the one of the manifest stored, and with it the verifier ties every file (annex included).
  const manifestBytes = await readFile(resolve(h.storageRoot, h.tenantId, 'dossiers', frozen.id, 'checksum-manifest.json'));
  assert.match(dossier.body.manifestSha256, /^[0-9a-f]{64}$/u);
  assert.equal(dossier.body.manifestSha256, sha256(manifestBytes));
  assert.equal(dossier.body.manifestSha256, dossier.body.artifacts.find((artifact) => artifact.artifactType === 'manifest').sha256);
  const anchored = await verifyDossierArchive(zip, { expectedSnapshotSha256: frozen.snapshotSha256, expectedManifestSha256: dossier.body.manifestSha256 });
  assert.equal(anchored.status, 'VALID_ANCHORED', JSON.stringify(anchored.errors));
  assert.equal((await verifyDossierArchive(zip, { expectedManifestSha256: '0'.repeat(64) })).valid, false, 'control: another manifest hash is refused');
  const read = await h.json(`/v2/review-snapshots/${frozen.id}`);
  assert.equal(read.body.manifestSha256, dossier.body.manifestSha256, 'the frozen review states the same hash');
  const again = await h.json(`/v2/review-snapshots/${frozen.id}/dossier`, { method: 'POST', body: {} });
  assert.equal(again.body.manifestSha256, dossier.body.manifestSha256, 'a replay gives the same hash');
  const wrong = await verifyDossierArchive(zip, { expectedSnapshotSha256: '0'.repeat(64) });
  assert.equal(wrong.valid, false, 'control: another digest is refused');
  const snapshot = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0].snapshot;
  const replaced = structuredClone(snapshot);
  replaced.assessments[0].outcome = replaced.assessments[0].outcome === 'PASS' ? 'FAIL' : 'PASS';
  const forged = await buildDossierArtifacts(replaced);
  assert.equal((await verifyDossierArchive(forged.zip, { expectedSnapshotSha256: frozen.snapshotSha256 })).valid, false, 'a replaced result does not verify against the recorded digest');
});

test('3. a frozen review in schema 1 gives the archive of the frozen schema 1 renderer, byte for byte', async () => {
  const golden = JSON.parse(await readFile(resolve('..', '..', 'packages', 'dossier', 'test', 'fixtures', 'dossier', 'frozen-v1', 'frozen-v1-en.snapshot.json'), 'utf8'));
  golden.evidence = [];
  const id = await insertSnapshot(golden);
  const dossier = await h.json(`/v2/review-snapshots/${id}/dossier`, { method: 'POST', body: {} });
  assert.equal(dossier.status, 201, JSON.stringify(dossier.body));
  const expected = await buildSchema1(golden, [], []);
  assert.ok((await zipOf(id)).equals(expected.zip), 'the archive of the service is the archive of the schema 1 program');
  // Control: a changed snapshot gives another archive, so the equality above can fail.
  const changed = structuredClone(golden); changed.assessments[0].outcome = changed.assessments[0].outcome === 'PASS' ? 'FAIL' : 'PASS';
  assert.ok(!(await buildSchema1(changed, [], [])).zip.equals(expected.zip));
});

test('4. a schema that is not known, and a snapshot that does not fit schema 2, are refused with their own code', async () => {
  const unknown = await insertSnapshot({ schemaVersion: '3.0.0' });
  const refused = await h.json(`/v2/review-snapshots/${unknown}/dossier`, { method: 'POST', body: {} });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(refused.body.error.code, 'DOSSIER_SCHEMA_UNSUPPORTED');
  const real = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0].snapshot;
  const broken = structuredClone(real); delete broken.subjectKinds; broken.assessments[0].subject = { kind: 'nonsense' };
  const invalidId = await insertSnapshot(broken);
  const invalid = await h.json(`/v2/review-snapshots/${invalidId}/dossier`, { method: 'POST', body: {} });
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));
  assert.equal(invalid.body.error.code, 'DOSSIER_SNAPSHOT_INVALID');
  const none = (await h.admin('SELECT count(*)::int AS n FROM dossier_artifacts WHERE snapshot_id = ANY($1::uuid[])', [[unknown, invalidId]])).rows[0].n;
  assert.equal(none, 0, 'nothing was stored for a refused snapshot');
});

// Decision D-AI-112: what a customer receives (the dossier and each file of it, the PDF with its streams inflated and its metadata) does not carry the name of the developer.
// The credit is in the footer of the product's own pages and in the package metadata; a document the customer hands to an authority is the customer's.
test('5. the dossier files, the ZIP and the PDF streams do not name the developer', async () => {
  const { readdir } = await import('node:fs/promises');
  const { inflateSync } = await import('node:zlib');
  const { readZip } = await import('../../../packages/dossier/src/verify/zip.mjs');
  const directory = resolve(h.storageRoot, h.tenantId, 'dossiers', frozen.id);
  const files = await readdir(directory);
  assert.ok(files.length >= 3, `files of the dossier: ${files.join(', ')}`);
  const NAME = /attentus/iu;
  const texts = [];
  const add = (label, buffer) => {
    texts.push([label, buffer.toString('latin1')]);
    if (buffer.subarray(0, 4).toString() === '%PDF') {
      for (const match of buffer.toString('latin1').matchAll(/stream\r?\n/gu)) {
        const start = match.index + match[0].length; const end = buffer.indexOf('endstream', start);
        try { texts.push([`${label} (stream)`, inflateSync(buffer.subarray(start, end)).toString('latin1')]); } catch { /* an uncompressed stream is already in the raw text */ }
      }
    }
  };
  for (const name of files) add(name, await readFile(resolve(directory, name)));
  for (const entry of readZip(await zipOf(frozen.id))) add(`zip:${entry.name}`, Buffer.from(entry.content));
  assert.ok(texts.some(([label]) => label.endsWith('.pdf') || label.includes('.pdf')), 'a PDF was inspected');
  assert.ok(texts.some(([label]) => label.endsWith('.json')) , 'a JSON file was inspected');
  for (const [label, text] of texts) assert.equal(NAME.test(text), false, `${label} names the developer`);
  // Control: the search does find the name when it is there.
  assert.equal(NAME.test('Developed by Attentus sp. z o.o.'), true);
});

// S20b-01: the review is compared with the rows it was made from before anything is built. A review inserted with a digest that matches its own (the digest alone
// proves only that the text was not changed since it was written) is refused, the refusal is an audit event, and nothing is stored.
test('6. a frozen review that differs from the database, with a matching digest, is refused with its code', async () => {
  const real = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0].snapshot;
  const control = structuredClone(real); control.frozenAt = '2026-12-24T08:00:00.000Z';
  const controlId = await insertSnapshot(control);
  const accepted = await h.json(`/v2/review-snapshots/${controlId}/dossier`, { method: 'POST', body: {} });
  assert.equal(accepted.status, 201, `the control: a review that matches the rows is built (${JSON.stringify(accepted.body)})`);
  const forged = structuredClone(real); forged.frozenAt = '2026-12-25T08:00:00.000Z';
  forged.assessments[0].outcome = forged.assessments[0].outcome === 'PASS' ? 'FAIL' : 'PASS';
  const forgedId = await insertSnapshot(forged);
  const refused = await h.json(`/v2/review-snapshots/${forgedId}/dossier`, { method: 'POST', body: {} });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.code, 'REVIEW_SNAPSHOT_DATABASE_MISMATCH');
  assert.equal((await h.admin('SELECT count(*)::int AS n FROM dossier_artifacts WHERE snapshot_id = $1', [forgedId])).rows[0].n, 0, 'nothing was stored');
  const events = await h.admin(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'dossier.refused' AND entity_id = $2`, [h.tenantId, forgedId]);
  assert.equal(events.rows.length, 1, 'the refusal is an event of the audit chain');
  assert.equal(events.rows[0].payload.code, 'REVIEW_SNAPSHOT_DATABASE_MISMATCH');
  assert.ok(events.rows[0].payload.differences.some((difference) => difference.kind === 'assessment' && /^differs/u.test(difference.why)));
});

// One dossier is built at a time in a process. The first request is held inside its build (the seam awaits a latch), the second arrives while it is held and is told
// to come back; when the latch is released the first completes, and a third request after it is built, so the gate opens again.
test('7. a second dossier request during a build is refused with 429 DOSSIER_BUSY, and the gate opens after the first', async () => {
  const real = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0].snapshot;
  const make = async (day) => { const copy = structuredClone(real); copy.frozenAt = `2026-12-${day}T08:00:00.000Z`; return insertSnapshot(copy); };
  const [firstId, secondId, thirdId] = [await make(10), await make(11), await make(12)];
  let release; const latch = new Promise((resolveLatch) => { release = resolveLatch; });
  let held; const heldSignal = new Promise((resolveHeld) => { held = resolveHeld; });
  dossierBuildHooks.afterAcquire = async () => { held(); await latch; };
  try {
    const first = h.json(`/v2/review-snapshots/${firstId}/dossier`, { method: 'POST', body: {} });
    await heldSignal;
    assert.equal(dossierBuildBusy(), true, 'the first request holds the gate');
    dossierBuildHooks.afterAcquire = null;
    const waiting = await h.raw(`/v2/review-snapshots/${secondId}/dossier`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    const second = { status: waiting.status, body: await waiting.json() };
    assert.equal(second.status, 429, JSON.stringify(second.body));
    assert.equal(second.body.error.code, 'DOSSIER_BUSY');
    // S20c-07: the one that waits is told when to come back, in the header and in the body (a build of a large review takes up to a few minutes).
    assert.equal(waiting.headers.get('retry-after'), '60');
    assert.equal(second.body.error.retryAfterSeconds, 60);
    assert.equal((await h.admin('SELECT count(*)::int AS n FROM dossier_artifacts WHERE snapshot_id = $1', [secondId])).rows[0].n, 0, 'nothing was built for the refused request');
    release();
    const done = await first;
    assert.equal(done.status, 201, JSON.stringify(done.body));
    assert.equal(dossierBuildBusy(), false, 'the gate is open after the build');
    const third = await h.json(`/v2/review-snapshots/${thirdId}/dossier`, { method: 'POST', body: {} });
    assert.equal(third.status, 201, JSON.stringify(third.body));
  } finally { dossierBuildHooks.afterAcquire = null; release(); }
});

// S20c-01: the holder of the verifier's password writes a review of its own. The database recorded, at each freeze, what it held (migration 118); the dossier requires the
// review to equal that record, as sets and in content. Five forgeries a reviewer wrote, each with a digest that matches its own text, and the genuine review as the control.
test('8. a review that differs from the record of the freeze in any of five ways is refused; the genuine one is built; the record cannot be changed', async () => {
  const real = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, frozen.id])).rows[0].snapshot;
  let day = 13;
  const attempt = async (change) => {
    const copy = structuredClone(real); copy.frozenAt = `2026-12-${String(day++).padStart(2, '0')}T08:00:00.000Z`; change(copy);
    const id = await insertSnapshot(copy);
    const response = await h.json(`/v2/review-snapshots/${id}/dossier`, { method: 'POST', body: {} });
    const stored = (await h.admin('SELECT count(*)::int AS n FROM dossier_artifacts WHERE snapshot_id = $1', [id])).rows[0].n;
    const audit = (await h.admin(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'dossier.refused' AND entity_id = $2`, [h.tenantId, id])).rows[0]?.payload;
    return { response, stored, audit };
  };
  const refusedWith = ({ response, stored, audit }, kind) => {
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.equal(response.body.error.code, 'REVIEW_SNAPSHOT_DATABASE_MISMATCH');
    assert.ok(audit?.differences?.some((difference) => difference.kind === kind), `the refusal in the audit chain names ${kind}: ${JSON.stringify(audit)?.slice(0, 300)}`);
    assert.equal(stored, 0, 'nothing was stored');
  };
  const flip = (outcome) => (outcome === 'PASS' ? 'FAIL' : 'PASS');
  // 1. a result other than the one in force (an old PASS in place of the FAIL in force, or the reverse)
  refusedWith(await attempt((s) => { s.assessments[0].outcome = flip(s.assessments[0].outcome); }), 'assessment');
  // 2. a result left out
  refusedWith(await attempt((s) => { s.assessments.pop(); }), 'assessment');
  // 3. a result the database does not hold as completed (a proposal that was rejected, written as PASS)
  refusedWith(await attempt((s) => { s.assessments.push({ ...structuredClone(s.assessments[0]), id: randomUUID(), outcome: 'PASS' }); }), 'assessment');
  // 4. a gap given as closed (or, when the review holds none, a gap that the database does not know)
  refusedWith(await attempt((s) => {
    if (s.gaps.length) s.gaps[0].status = s.gaps[0].status === 'closed' ? 'open' : 'closed';
    else s.gaps.push({ id: 'GAP-FORGED', packaging_id: s.packaging[0].id, subject: { kind: 'packaging', packagingId: s.packaging[0].id }, rule_id: 'X', rule_version: '1.0.0', deduplication_key: 'x', current_assessment_id: randomUUID(), status: 'closed', owner_id: null, remediation_notes: null, remediation_evidence_ids: [], history: [] });
  }), 'gap');
  // 5. the name of the organisation, and an explanation
  refusedWith(await attempt((s) => { s.organization.name = 'Another organisation'; }), 'organization');
  refusedWith(await attempt((s) => { s.assessments[0].explanation = { ...(s.assessments[0].explanation ?? {}), forged: 'a reason that was not given' }; }), 'assessment');
  // The control: the genuine review, with only its instant changed, is built, so the refusals above can fail to happen.
  const control = await attempt((s) => { void s; });
  assert.equal(control.response.status, 201, JSON.stringify(control.response.body));
  assert.ok(control.stored >= 3);
  // The record is written by the trigger and cannot be changed or removed by hand, even by the owner.
  await assert.rejects(() => h.admin('UPDATE review_snapshot_basis SET facts = \'{}\'::jsonb WHERE tenant_id = $1', [h.tenantId]), /not changed/u);
  await assert.rejects(() => h.admin('DELETE FROM review_snapshot_basis WHERE tenant_id = $1', [h.tenantId]), /not changed/u);
  assert.ok((await h.admin('SELECT count(*)::int AS n FROM review_snapshot_basis WHERE tenant_id = $1 AND snapshot_id = $2', [h.tenantId, frozen.id])).rows[0].n > 0);
});
